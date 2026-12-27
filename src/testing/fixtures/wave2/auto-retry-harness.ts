import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createTestEnv, type TestEnv } from "../../test-env";

// W2-03: the categorise and strategy steps of shipwright-auto-retry.yml, run for real. The `run:`
// scripts are read from the workflow YAML and executed with bash. `gh`, the bot-comment and retry
// readers are stubbed; the classifier is the real `src/cli.ts`, run through Bun. Nothing here
// re-implements the workflow logic.
export const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const SYSTEM_PATH = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"];

export interface Step {
  readonly name?: string;
  readonly if?: string;
  readonly run?: string;
}
export const steps: readonly Step[] = parse(
  readFileSync(join(REPO, ".github/workflows/shipwright-auto-retry.yml"), "utf8"),
).jobs["auto-retry"].steps;

export function stepNamed(name: string): Step {
  const step = steps.find((s) => s.name === name);
  if (step?.run === undefined) throw new Error(`no run script for step: ${name}`);
  return step;
}

export const CATEGORIZE = stepNamed("Categorize error from run logs");
export const STRATEGY = stepNamed("Check retry count and determine strategy");

export interface Fixture {
  readonly logFailed: string;
  readonly jobs: string;
  readonly conclusion?: string;
  /** What retry-state.sh prints, in place of an issue without markers. */
  readonly retryState?: Readonly<Record<string, unknown>>;
  /** What `gh api` prints. */
  readonly api?: string;
  /** What `gh issue view` prints about the issue. */
  readonly issue?: Readonly<Record<string, unknown>>;
  /** What the failed run kept for a run that goes on with it. */
  readonly kept?: readonly Readonly<Record<string, unknown>>[];
  readonly stubBun?: { readonly out: string; readonly rc: number };
}

export const NO_TIMEOUT = JSON.stringify({
  jobs: [{ conclusion: "failure", steps: [{ conclusion: "failure" }] }],
});
const GH_STUB = `#!/usr/bin/env bash
case "$*" in
  "api "*"/artifacts?"*) cat "$STUB_KEPT" ;;
  "issue view"*) cat "$STUB_ISSUE" ;;
  "api "*) cat "$STUB_API" ;;
  *"--log-failed"*) cat "$STUB_LOG_FAILED" ;;
  *"--json jobs"*) cat "$STUB_JOBS" ;;
  *"run view"*) cat "$STUB_LOG_FAILED" ;;
  *) echo "$*" >> "$STUB_CALLS" ;;
esac
`;
const BUN_STUB = `#!/usr/bin/env bash
printf '%s' "$STUB_BUN_OUT"
exit "$STUB_BUN_RC"
`;

function writeExec(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

export interface Sandbox {
  readonly work: string;
  readonly binDir: string;
  readonly calls: string;
  readonly output: string;
}

/** A working directory that looks like the repo root: the real src, stubbed scripts/ci readers. */
function sandbox(env: TestEnv, fx: Fixture): Sandbox {
  const work = join(env.root, "work");
  const binDir = join(work, "bin");
  mkdirSync(binDir, { recursive: true });
  for (const entry of ["src", "node_modules", "package.json", "tsconfig.json"]) {
    symlinkSync(join(REPO, entry), join(work, entry));
  }
  writeExec(join(work, "scripts/ci/bot-comments.sh"), "#!/usr/bin/env bash\necho '[]'\n");
  const marks = { retry: 0, abandoned: false, retried: false, watchdog_cancelled: false };
  const retryState = JSON.stringify({ ...marks, ...fx.retryState });
  writeExec(join(work, "scripts/ci/retry-state.sh"), `#!/usr/bin/env bash\necho '${retryState}'\n`);
  writeExec(join(binDir, "gh"), GH_STUB);
  if (fx.stubBun !== undefined) writeExec(join(binDir, "bun"), BUN_STUB);
  writeFileSync(join(work, "failed.log"), fx.logFailed);
  writeFileSync(join(work, "jobs.json"), fx.jobs);
  writeFileSync(join(work, "api.json"), fx.api ?? "");
  writeFileSync(join(work, "kept.json"), JSON.stringify({ artifacts: fx.kept ?? [] }));
  const open = { number: 42, state: "OPEN", labels: [] };
  writeFileSync(join(work, "issue.json"), JSON.stringify({ ...open, ...fx.issue }));
  symlinkSync(join(REPO, "scripts/lib"), join(work, "scripts/lib"));
  symlinkSync(join(REPO, "scripts/ci/kept-run.sh"), join(work, "scripts/ci/kept-run.sh"));
  writeExec(join(work, "scripts/ci/pipeline-active.sh"), "#!/usr/bin/env bash\necho false\n");
  const calls = join(work, "calls.txt");
  writeFileSync(calls, "");
  return { work, binDir, calls, output: join(work, "output.txt") };
}

/** The single-line outputs that a step wrote to $GITHUB_OUTPUT. */
function outputsOf(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.includes("<<")) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

export function run(
  env: TestEnv,
  sb: Sandbox,
  fx: Fixture,
  step: Step,
  vars: Record<string, string>,
): { code: number; out: Record<string, string>; stdout: string } {
  const script = join(sb.work, `step-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(script, step.run ?? "");
  writeFileSync(sb.output, "");
  const bunDirs = fx.stubBun === undefined ? [] : [sb.binDir];
  const proc = Bun.spawnSync(["bash", "-eo", "pipefail", script], {
    cwd: sb.work,
    env: {
      // A fixed PATH: the stubs, the bun that runs the test, and the standard tool directories.
      PATH: [...bunDirs, sb.binDir, dirname(process.execPath), ...SYSTEM_PATH].join(":"),
      HOME: env.home,
      RUNNER_TEMP: sb.work,
      GITHUB_OUTPUT: sb.output,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_SERVER_URL: "https://github.example",
      RUN_ID: "100",
      CONCLUSION: "failure",
      ISSUE_NUMBER: "42",
      STUB_LOG_FAILED: join(sb.work, "failed.log"),
      STUB_JOBS: join(sb.work, "jobs.json"),
      STUB_API: join(sb.work, "api.json"),
      STUB_KEPT: join(sb.work, "kept.json"),
      STUB_ISSUE: join(sb.work, "issue.json"),
      GITHUB_REF_NAME: "main",
      STUB_CALLS: sb.calls,
      STUB_BUN_OUT: fx.stubBun?.out ?? "",
      STUB_BUN_RC: String(fx.stubBun?.rc ?? 0),
      ...vars,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode ?? -1, out: outputsOf(sb.output), stdout: proc.stdout.toString() };
}

export function withSandbox<T>(fx: Fixture, body: (env: TestEnv, sb: Sandbox) => T): T {
  const env = createTestEnv();
  try {
    return body(env, sandbox(env, fx));
  } finally {
    env.cleanup();
  }
}
