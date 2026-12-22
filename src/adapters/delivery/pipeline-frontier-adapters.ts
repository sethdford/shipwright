import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  DecomposedTaskSpec,
  PipelineFactoryEvalOutcome,
  PipelineHoldoutOutcome,
  PipelineIntelligencePort,
} from "../../contexts/delivery";
import { selectAffectedTests } from "../../contexts/intelligence";
import { renderLessonsPromptSection } from "../../contexts/learning";
import {
  type FactoryEvalCaseRun,
  gateFactoryEval,
  renderFactoryEvalMarkdown,
  summarizeFactoryEval,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { BashCommandRunner, testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";
import { DurabilityMemoryStore } from "../state/durability-memory-store";

async function listGitLines(runner: ProcessRunner, cwd: string, argv: string[]): Promise<string[]> {
  const res = await runOrFail(runner, { argv, cwd, timeoutMs: 15_000 });
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function depsFor(item: Record<string, unknown>) {
  if (Array.isArray(item.dependsOn)) return item.dependsOn.map(String);
  if (Array.isArray(item.depends_on))
    return item.depends_on.map((d) => (typeof d === "number" ? `task-${d + 1}` : String(d)));
  return [];
}

function parseTaskDagList(raw: unknown): DecomposedTaskSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: DecomposedTaskSpec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object" || typeof item.title !== "string") continue;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `task-${i + 1}`;
    const deps = depsFor(item);
    const owned = Array.isArray(item.ownedPaths) ? item.ownedPaths.map(String) : [];
    out.push({
      id,
      title: item.title,
      description: typeof item.description === "string" ? item.description : item.title,
      dependsOn: deps,
      ...(owned.length > 0 ? { ownedPaths: owned } : {}),
    });
  }
  return out;
}

async function loadDecomposedDagImpl(
  durability: Durability,
  repoRoot: string,
  issueNumber: string,
): Promise<readonly DecomposedTaskSpec[]> {
  const artifactPath = join(repoRoot, ".claude", "pipeline-artifacts", "task-dag.json");
  if (existsSync(artifactPath)) {
    try {
      const parsed = JSON.parse(readFileSync(artifactPath, "utf8")) as {
        tasks?: unknown;
        subtasks?: unknown;
      };
      const list = parseTaskDagList(parsed.tasks ?? parsed.subtasks ?? parsed);
      if (list.length > 0) return list;
    } catch {
      // Fall through to durability journal
    }
  }
  if (!issueNumber) return [];
  const runId = `planning:decompose:plan:${issueNumber}`;
  const entries = await durability.journal.read(runId);
  if (!entries.ok || entries.value.length === 0) return [];
  const latest = entries.value[entries.value.length - 1]?.data as
    | { subtasks?: unknown; tasks?: unknown }
    | undefined;
  return parseTaskDagList(latest?.tasks ?? latest?.subtasks);
}

/** File names come from agent-written commits: only plain ones may enter a shell command (#8534). */
const SHELL_SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._/@+-]*$/;

function usesBunTest(repoRoot: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    return Object.values(pkg.scripts ?? {}).some((s) => /\bbun test\b/.test(String(s)));
  } catch {
    return false;
  }
}

/** The affected tests' command, or undefined to run the full suite. */
async function selectFastTestCmdImpl(
  runner: ProcessRunner,
  repoRoot: string,
  baseBranch: string,
): Promise<string | undefined> {
  if (!usesBunTest(repoRoot)) return undefined;
  const [changed, allFiles] = await Promise.all([
    listGitLines(runner, repoRoot, ["git", "diff", "--name-only", `${baseBranch}...HEAD`]),
    listGitLines(runner, repoRoot, ["git", "ls-files"]),
  ]);
  if (changed.length === 0 || allFiles.length === 0) return undefined;
  const sel = selectAffectedTests(changed, [], allFiles);
  if (sel.fallbackToFullSuite || sel.selectedTests.length === 0) return undefined;
  const tsTests = sel.selectedTests.filter((p) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p));
  if (tsTests.length === 0 || !tsTests.every((p) => SHELL_SAFE_PATH.test(p))) return undefined;
  return `bun test ${tsTests.join(" ")}`;
}

async function verifyHiddenHoldoutsImpl(
  env: Readonly<Record<string, string | undefined>>,
  runner: ProcessRunner,
  repoRoot: string,
): Promise<PipelineHoldoutOutcome | null> {
  const holdoutDir = env.SHIPWRIGHT_HOLDOUT_DIR?.trim() || join(repoRoot, ".claude", "holdouts");
  if (!existsSync(holdoutDir)) return null;
  const files = readdirSync(holdoutDir)
    .filter((f) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f))
    .map((f) => join(holdoutDir, f));
  if (files.length === 0) return null;
  const cmdRunner = new BashCommandRunner(runner, testEnv(env));
  const res = await cmdRunner.run(`bun test ${files.join(" ")}`, repoRoot, 180_000);
  if (!res.ok) {
    return { passed: false, totalCases: files.length, passedCases: 0, output: res.error.message };
  }
  return {
    passed: res.value.passed,
    totalCases: files.length,
    passedCases: res.value.passed ? files.length : 0,
    output: res.value.tail,
  };
}

function evaluateFactoryGateImpl(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string,
): PipelineFactoryEvalOutcome | null {
  const mode = env.SHIPWRIGHT_FACTORY_EVAL?.trim().toLowerCase();
  if (mode !== "advisory" && mode !== "enforce") return null;
  const file = join(repoRoot, ".claude", "pipeline-artifacts", "factory-eval.json");
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      candidateRuns?: readonly FactoryEvalCaseRun[];
      baselineRuns?: readonly FactoryEvalCaseRun[];
    };
    const cand = summarizeFactoryEval(raw.candidateRuns ?? []);
    const base = raw.baselineRuns ? summarizeFactoryEval(raw.baselineRuns) : undefined;
    const report = gateFactoryEval(cand, base);
    return {
      verdict: report.verdict,
      blocking: mode === "enforce" && report.verdict === "regress",
      summary:
        report.regressions.length > 0
          ? report.regressions.join("; ")
          : `${report.verdict}: ${(cand.overallPassRate * 100).toFixed(1)}% pass`,
      markdown: renderFactoryEvalMarkdown(report),
    };
  } catch {
    return null;
  }
}

/** Frontier adapter hooks: durable memory recall/writeback, semantic fast tests, TaskDag, holdouts, and eval gate. */
export function buildFrontierIntelligenceHooks(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
): Pick<
  PipelineIntelligencePort,
  | "recallMemoryLessons"
  | "recordPipelineLesson"
  | "selectFastTestCmd"
  | "loadDecomposedDag"
  | "verifyHiddenHoldouts"
  | "evaluateFactoryGate"
> {
  const memStore = new DurabilityMemoryStore(durability);
  return {
    recallMemoryLessons: async ({ changedPaths, labels }) => {
      const lessons = await memStore.recallForIssue(changedPaths, labels, 5);
      return lessons.length > 0 ? renderLessonsPromptSection(lessons) : "";
    },
    recordPipelineLesson: async (input) => {
      await memStore.recordFeedback({
        id: `pipeline:${input.runId}`,
        kind: input.outcome === "failure" ? "production_incident" : "review_rework",
        areaPrefix: "src/",
        symptom: input.lastError || `Pipeline rework on ${input.goal}`,
        preventiveRule: input.lastError
          ? `Avoid regression seen in ${input.runId}: ${input.lastError.slice(0, 160)}`
          : `Verify acceptance tests before handoff on: ${input.goal.slice(0, 120)}`,
        labels: input.labels,
        occurredAt: new Date().toISOString(),
      });
    },
    selectFastTestCmd: (repoRoot, baseBranch) =>
      selectFastTestCmdImpl(runner, repoRoot, baseBranch),
    loadDecomposedDag: (repoRoot, issueNumber) =>
      loadDecomposedDagImpl(durability, repoRoot, issueNumber),
    verifyHiddenHoldouts: (repoRoot) => verifyHiddenHoldoutsImpl(env, runner, repoRoot),
    evaluateFactoryGate: async (repoRoot) => evaluateFactoryGateImpl(env, repoRoot),
  };
}
