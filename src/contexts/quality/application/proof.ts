import type { AdapterError } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import { NO_CONFIG, type ProofConfig, parseProofConfig } from "../domain/proof/config";
import { detectApp } from "../domain/proof/detect";
import { CONFIG_FILE, type ProofPlan, planProof, type WebPlan } from "../domain/proof/plan";
import { redact, tail } from "../domain/proof/redact";
import { renderProofSection } from "../domain/proof/render";
import {
  type CliResult,
  type FlowResult,
  judgeProof,
  type ProofMode,
  type ProofVerdict,
  proofBlocks,
  type WebResult,
} from "../domain/proof/result";
import type { ProofPorts, RunningApp } from "../proof-ports";

/**
 * Run-the-app proof (ADR-0019): start the changed app, drive the changed flows, record what
 * happened, and render it as a PR section with links to the artifacts.
 */

export interface ProofRequest {
  readonly baseRef: string;
  readonly mode: ProofMode;
  readonly publish: boolean;
  /** Names the published folder, e.g. the branch. */
  readonly label: string;
  readonly video: boolean;
  /** Plan only: detect and print what would run, run nothing. */
  readonly dryRun: boolean;
}

export interface ProofReport {
  readonly plan: ProofPlan;
  readonly web: WebResult | null;
  readonly cli: readonly CliResult[];
  readonly verdict: ProofVerdict;
  readonly blocked: boolean;
  readonly baseUrl: string | null;
  readonly publishError: string | null;
  readonly outDir: string;
  readonly section: string;
}

const LOG_MAX = 200_000;
/** Server log lines shown in the PR when the app did not start. */
const START_LOG_INLINE = 2_000;
const CLI_TIMEOUT_MS = 120_000;
const EMPTY_PLAN: ProofPlan = { web: null, cli: [], notes: [], problems: [] };

async function loadBaseConfig(
  ports: ProofPorts,
  baseRef: string,
): Promise<{ baseConfig: ProofConfig | undefined; problems: string[] }> {
  const baseRaw = await ports.repo.baseConfig(baseRef);
  if (!baseRaw.ok) {
    return {
      baseConfig: undefined,
      problems: [`could not read base ${CONFIG_FILE}: ${baseRaw.error.message}`],
    };
  }
  const parsed = parseProofConfig(baseRaw.value);
  return { baseConfig: parsed.ok ? parsed.config : NO_CONFIG, problems: [] };
}

async function makePlan(
  ports: ProofPorts,
  baseRef: string,
): Promise<Result<ProofPlan, AdapterError>> {
  const raw = await ports.repo.config();
  if (!raw.ok) return raw;
  const parsed = parseProofConfig(raw.value);
  const facts = await ports.repo.facts();
  if (!facts.ok) return facts;
  const changed = await ports.repo.changedFiles(baseRef);
  const extraProblems: string[] = [];
  if (!changed.ok)
    extraProblems.push(`could not determine changed files: ${changed.error.message}`);
  const changedList = changed.ok ? changed.value : [];
  let baseConfig: ProofConfig | undefined;
  if (changedList.includes(CONFIG_FILE)) {
    const base = await loadBaseConfig(ports, baseRef);
    baseConfig = base.baseConfig;
    extraProblems.push(...base.problems);
  }
  const port = await ports.launcher.freePort();
  return ok(
    planProof({
      config: parsed.ok ? parsed.config : NO_CONFIG,
      configProblems: parsed.ok ? [] : parsed.problems,
      baseConfig,
      extraProblems,
      profile: detectApp(facts.value),
      changed: changedList,
      port,
    }),
  );
}

async function saveLog(ports: ProofPorts, path: string, text: string): Promise<string> {
  await ports.artifacts.write(path, redact(tail(text, LOG_MAX)));
  return path;
}

async function runWeb(
  ports: ProofPorts,
  plan: WebPlan,
  video: boolean,
  startLogs: Record<string, string>,
): Promise<WebResult> {
  const started = await ports.launcher.start({
    argv: plan.start,
    port: plan.port,
    url: plan.url,
    readyPath: plan.readyPath,
    readyTimeoutMs: plan.readyTimeoutMs,
  });
  if (!started.ok) {
    const serverLog = await saveLog(ports, "web/server.log", started.log);
    startLogs[serverLog] = redact(tail(started.log, START_LOG_INLINE));
    return { status: "start_failed", reason: started.reason, serverLog };
  }
  try {
    return await browse(ports, plan, video, started.app);
  } finally {
    await started.app.stop();
  }
}

async function browse(
  ports: ProofPorts,
  plan: WebPlan,
  video: boolean,
  app: RunningApp,
): Promise<WebResult> {
  const missing = await ports.browser.unavailable();
  if (missing !== null) {
    const reason = `the app started at ${app.url}, but no screenshots: ${missing}`;
    const serverLog = await saveLog(ports, "web/server.log", app.log());
    return { status: "browser_unavailable", reason, serverLog };
  }
  const save = async (rel: string, bytes: Uint8Array) => {
    await ports.artifacts.write(`web/${rel}`, bytes);
  };
  const request = { baseUrl: app.url, flows: plan.flows, save, allowHosts: plan.allowHosts, video };
  const flows = await ports.browser.run(request).catch((e: unknown) => e);
  const serverLog = await saveLog(ports, "web/server.log", app.log());
  if (!Array.isArray(flows)) {
    const reason = `the app started at ${app.url}, but the browser failed: ${String(flows)}`;
    return { status: "browser_unavailable", reason: reason.slice(0, 300), serverLog };
  }
  return {
    status: "ran",
    url: app.url,
    flows: (flows as readonly FlowResult[]).map(prefixWeb),
    serverLog,
  };
}

/** The driver names files relative to web/; the report names them relative to the run folder. */
function prefixWeb(flow: FlowResult): FlowResult {
  return {
    ...flow,
    screenshots: flow.screenshots.map((s) => ({ ...s, file: `web/${s.file}` })),
    video: flow.video === null ? null : `web/${flow.video}`,
  };
}

async function runCli(
  ports: ProofPorts,
  plan: ProofPlan,
): Promise<{ results: CliResult[]; texts: Record<string, string> }> {
  const results: CliResult[] = [];
  const texts: Record<string, string> = {};
  for (const [i, run] of plan.cli.entries()) {
    const r = await ports.cli.run(run.argv, CLI_TIMEOUT_MS);
    const stderr = r.stderr ? `\n${r.stderr}` : "";
    const timedOut = r.timedOut ? ", timed out" : "";
    const log = `$ ${run.argv.join(" ")}\n${r.stdout}${stderr}\n[exit ${r.exitCode}${timedOut}]`;
    const text = redact(tail(log, LOG_MAX));
    const transcript = `cli/${i + 1}.txt`;
    await ports.artifacts.write(transcript, text);
    texts[transcript] = text;
    results.push({
      name: run.name,
      argv: run.argv,
      exitCode: r.exitCode,
      expectExit: run.expectExit,
      timedOut: r.timedOut,
      transcript,
    });
  }
  return { results, texts };
}

/** Exactly the files this run reported: a reused output folder never leaks an older run's files. */
export function reportedFiles(web: WebResult | null, cli: readonly CliResult[]): string[] {
  const files = cli.map((r) => r.transcript);
  if (web !== null) files.push(web.serverLog);
  if (web?.status === "ran")
    for (const f of web.flows) {
      files.push(...f.screenshots.map((s) => s.file));
      if (f.video !== null) files.push(f.video);
    }
  return [...new Set(files)];
}

async function publish(ports: ProofPorts, req: ProofRequest, paths: readonly string[]) {
  const digests = ports.artifacts.digests();
  const files = paths.flatMap((path) => {
    const sha256 = digests.get(path);
    return sha256 === undefined ? [] : [{ path, sha256 }];
  });
  if (!req.publish || files.length === 0) return { baseUrl: null, publishError: null };
  const r = await ports.publisher.publish(ports.artifacts.dir, req.label, files);
  return r.ok
    ? { baseUrl: r.value, publishError: null }
    : { baseUrl: null, publishError: r.error.message };
}

function finish(
  ports: ProofPorts,
  req: ProofRequest,
  parts: {
    plan: ProofPlan;
    web: WebResult | null;
    cli: readonly CliResult[];
    texts: Record<string, string>;
    baseUrl: string | null;
    publishError: string | null;
  },
): ProofReport {
  const verdict = judgeProof(parts.web, parts.cli, parts.plan.problems);
  const shown = parts.publishError
    ? {
        ...verdict,
        warnings: [...verdict.warnings, `artifacts not published: ${parts.publishError}`],
      }
    : verdict;
  const view = { ...parts, verdict: shown, outDir: ports.artifacts.dir };
  return {
    ...parts,
    verdict: shown,
    blocked: proofBlocks(req.mode, verdict),
    outDir: ports.artifacts.dir,
    section: renderProofSection(view),
  };
}

export async function runProof(
  ports: ProofPorts,
  req: ProofRequest,
): Promise<Result<ProofReport, AdapterError>> {
  const none = { web: null, cli: [], texts: {}, baseUrl: null, publishError: null };
  if (req.mode === "off")
    return ok(
      finish(ports, req, {
        plan: { ...EMPTY_PLAN, notes: ["proof is off (SHIPWRIGHT_PROOF=off)"] },
        ...none,
      }),
    );
  const plan = await makePlan(ports, req.baseRef);
  if (!plan.ok) return plan;
  if (req.dryRun) return ok(finish(ports, req, { plan: plan.value, ...none }));
  const startLogs: Record<string, string> = {};
  const web = plan.value.web ? await runWeb(ports, plan.value.web, req.video, startLogs) : null;
  const cli = await runCli(ports, plan.value);
  const pub = await publish(ports, req, reportedFiles(web, cli.results));
  const report = finish(ports, req, {
    plan: plan.value,
    web,
    cli: cli.results,
    texts: { ...cli.texts, ...startLogs },
    ...pub,
  });
  await ports.artifacts.write(
    "report.json",
    JSON.stringify({ ...report, section: undefined }, null, 2),
  );
  await ports.artifacts.write("proof.md", report.section);
  return ok(report);
}
