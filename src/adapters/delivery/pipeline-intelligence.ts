import { createHash } from "node:crypto";
import type {
  PipelineIntelligencePort,
  PipelineMergeRiskSummary,
  PipelineProofPort,
  PipelineProofSummary,
  PipelineRouteAdvice,
} from "../../contexts/delivery";
import { briefInputs, loadGuidance, renderBrief } from "../../contexts/governance";
import {
  buildBrief,
  detectDurationAnomaly,
  RepoSession,
  type RoutingDecision,
  recordOutcome,
  routeIssue,
  SIZE_SCALE,
  settledTier,
} from "../../contexts/intelligence";
import { classifyFailure, ofRepo, usualStageSeconds } from "../../contexts/learning";
import {
  NO_SIGNALS,
  type ProofMode,
  runProof,
  type ScoreReport,
  scoreChange,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { pastRuns } from "../../shared/kernel/past-runs";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { ok, type Result } from "../../shared/kernel/result";
import { gateUntrustedInput } from "../agent/untrusted";
import { GitRepoDocs } from "../git/git-repo-docs";
import { buildProofPorts } from "../proof/build-proof-ports";
import {
  buildRepoModelPorts,
  buildRoutingPorts,
  buildVerifierPorts,
} from "../state/build-durable-ports";
import { NodeFileReader } from "../state/node-file-reader";
import { RunHistoryReader } from "../state/run-history-reader";
import { buildFrontierIntelligenceHooks } from "./pipeline-frontier-adapters";
import { lessonRepo } from "./run-lessons";

function parseProofMode(raw: string | undefined): ProofMode {
  const v = raw?.trim().toLowerCase();
  if (v === "enforce" || v === "advisory" || v === "off") return v;
  return "advisory";
}

/** `SHIPWRIGHT_ROUTE_MODE`: `size` when unset (ADR-0060). A value nobody knows only logs. */
function parseRouterMode(raw: string | undefined): PipelineRouteAdvice["applies"] {
  const mode = raw?.trim().toLowerCase() || "size";
  if (mode === "apply") return "all";
  return mode === "size" ? "size" : "nothing";
}

function workTier(d: RoutingDecision, applies: PipelineRouteAdvice["applies"]) {
  const { tier } = d.difficulty;
  return SIZE_SCALE[applies === "size" ? settledTier(tier, d.inputs.features) : tier].effort;
}

async function routeWorkImpl(
  routingPorts: ReturnType<typeof buildRoutingPorts>,
  applies: PipelineRouteAdvice["applies"],
  input: Parameters<NonNullable<PipelineIntelligencePort["routeWork"]>>[0],
  repo: string,
): Promise<Result<PipelineRouteAdvice, AdapterError>> {
  const res = await routeIssue(routingPorts, {
    issueText: { title: input.title, body: input.body, labels: input.labels },
    mode: applies === "nothing" ? "shadow" : "apply",
    ...(input.issueNumber === undefined ? {} : { issue: input.issueNumber }),
    repo,
    overrides: {},
  });
  if (!res.ok) return res;
  const d = res.value;
  return ok({
    decisionId: d.id,
    applies,
    tier: workTier(d, applies),
    score: d.difficulty.score,
    model: d.applied.model,
    effort: d.applied.effort,
    attempts: d.applied.attempts,
    budgetUsd: d.applied.budgetUsd,
    template: d.applied.template,
    reasons: d.difficulty.reasons,
  });
}

async function loadBriefImpl(
  env: Readonly<Record<string, string | undefined>>,
  docs: GitRepoDocs,
  repoRoot: string,
  baseBranch: string,
): Promise<string> {
  if (env.SHIPWRIGHT_GOVERNANCE?.trim().toLowerCase() === "off") return "";
  const loaded = await loadGuidance(docs, { root: repoRoot, ref: baseBranch });
  if (!loaded.ok) return "";
  const inputs = briefInputs(loaded.value, {
    governance: true,
    lessons: true,
    context: { text: "", paths: [] },
  });
  return renderBrief(inputs.docs, inputs.lessons);
}

async function loadRepoBriefImpl(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string,
  query: string,
): Promise<string> {
  if (env.SHIPWRIGHT_REPO_MODEL?.trim().toLowerCase() === "off") return "";
  const session = new RepoSession(buildRepoModelPorts(env), repoRoot);
  const res = await buildBrief(session, query);
  return res.ok ? res.value.text : "";
}

function verdictFor(r: ScoreReport) {
  if (r.decision.verdict === "block") return "block";
  if (r.decision.verdict === "warn") return "warn";
  return "pass";
}

async function scoreMergeRiskImpl(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  input: Parameters<NonNullable<PipelineIntelligencePort["scoreMergeRisk"]>>[0],
): Promise<PipelineMergeRiskSummary | null> {
  if (env.SHIPWRIGHT_VERIFY?.trim().toLowerCase() === "off") return null;
  const ports = buildVerifierPorts(env, input.repoRoot, durability);
  const mode = env.SHIPWRIGHT_VERIFY?.trim().toLowerCase() === "enforce" ? "enforce" : "advisory";
  const res = await scoreChange(ports, {
    baseRef: input.baseBranch,
    title: input.title,
    body: input.body,
    mode,
    signals: { ...NO_SIGNALS, ownTestsPass: input.ownTestsPass },
    critic: null,
  });
  if (!res.ok) return null;
  const r = res.value;
  const verdict = verdictFor(r);
  return {
    probability: r.probability,
    verdict,
    model: r.model,
    drivers: r.drivers.slice(0, 4).map((d) => `${d.feature}:${d.effect.toFixed(2)}`),
  };
}

/** Reads the history anew each time: another run may have finished since. */
function paceHooks(
  env: Readonly<Record<string, string | undefined>>,
  runner: ProcessRunner,
): Pick<PipelineIntelligencePort, "repoName" | "stagePace"> {
  const repoName = (repoRoot: string) => lessonRepo(runner, repoRoot);
  return {
    repoName,
    stagePace: async (repoRoot, stage, seconds) => {
      const events = await RunHistoryReader.fromEnv(env)
        .events()
        .catch(() => []);
      const usual = usualStageSeconds(pastRuns(ofRepo(events, await repoName(repoRoot))), stage);
      if (usual === null) return null;
      const { status } = detectDurationAnomaly(seconds, usual);
      return { level: status === "unknown" ? "normal" : status, usualSeconds: usual };
    },
  };
}

/**
 * Production adapter wiring ADR-0010 (`governance`), ADR-0014 (`route`), ADR-0016 (repository model),
 * ADR-0012/0018 (`verify`), SHA-256 digests, and TS untrusted prompt-injection gating.
 */
export function buildPipelineIntelligenceAdapter(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
): PipelineIntelligencePort {
  const routingPorts = buildRoutingPorts(env, durability);
  const docs = new GitRepoDocs(runner, new NodeFileReader());
  const applies = parseRouterMode(env.SHIPWRIGHT_ROUTE_MODE);
  return {
    gateUntrusted: (texts, labels) => gateUntrustedInput(texts, labels),
    routeWork: async (input) =>
      routeWorkImpl(routingPorts, applies, input, await lessonRepo(runner, input.repoRoot)),
    recordRouteOutcome: async ({ agentFailure, ...outcome }) => {
      const failureClass = agentFailure && classifyFailure({ kind: agentFailure });
      await recordOutcome(routingPorts, { ...outcome, ...(failureClass ? { failureClass } : {}) });
    },
    loadGovernanceBrief: (repoRoot, baseBranch) => loadBriefImpl(env, docs, repoRoot, baseBranch),
    loadRepoBrief: (repoRoot, query) => loadRepoBriefImpl(env, repoRoot, query),
    ...paceHooks(env, runner),
    ...buildFrontierIntelligenceHooks(env, durability, runner),
    scoreMergeRisk: (input) => scoreMergeRiskImpl(env, durability, input),
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
  };
}

/**
 * Production adapter wiring ADR-0019 (`shipwright proof`) into `PipelineProofPort`.
 * Respects `SHIPWRIGHT_PROOF` (`off` | `advisory` | `enforce`; defaults to `off` when unset in
 * headless/test environments unless explicitly enabled so non-app repos don't incur browser startup).
 */
export function buildPipelineProofAdapter(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
  durability: Durability,
): PipelineProofPort | undefined {
  const raw = env.SHIPWRIGHT_PROOF;
  if (!raw || raw.trim().toLowerCase() === "off") return undefined;
  const mode = parseProofMode(raw);
  return {
    async runAppProof(
      repoRoot: string,
      baseRef: string,
      label: string,
    ): Promise<Result<PipelineProofSummary, AdapterError>> {
      const ports = buildProofPorts(env, repoRoot, shipwrightRoot, null, durability);
      const res = await runProof(ports, {
        baseRef,
        mode,
        publish: env.SHIPWRIGHT_PROOF_PUBLISH === "1",
        label,
        video: env.SHIPWRIGHT_PROOF_VIDEO === "1",
        dryRun: false,
      });
      if (!res.ok) return res;
      return ok({
        status: res.value.verdict.status,
        blocked: res.value.blocked,
        section: res.value.section,
        failures: res.value.verdict.failures,
      });
    },
  };
}
