/** Runs the test suites and the tour with coverage and Sonar's rules over `src/`, and reads their reports. */
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { Glob } from "bun";
import { addReport, type Lines, lineTotals } from "./coverage";
import { describeFinding, type Measured } from "./score";

const ROOT = resolve(import.meta.dir, "../..");
const SONAR = join(ROOT, "tools/assurance/sonar");
/** The parts of `test:ts` too: each runs in a process of its own. */
export const SUITES = {
  contexts: ["./src/contexts", "./src/cli", "./src/shared"],
  adapters: ["./src/adapters"],
  whole: ["./src/main.test.ts", "./src/shutdown.test.ts", "./src/testing"],
} as const;
/** Judged by `test:ts` alone: no command needs them for its bar, and they slow down the tests that count. */
export const TOOL_SUITE = { tools: ["./tools"] } as const;

export function sourceFiles(): readonly string[] {
  return [...new Glob("src/**/*.ts").scanSync(ROOT)]
    .filter((f) => !/\.test\.ts$|\.d\.ts$|^src\/testing\//.test(f))
    .sort((a, b) => a.localeCompare(b));
}

const LIMIT_MS = 12 * 60_000;
/** Bun versions count lines differently, by several points per command, so one version measures. */
const MEASURED_WITH = "1.4.5";

/** Runs one part and says when it starts and ends, so a log shows which part is slow or stuck. */
async function run(
  name: string,
  argv: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<void> {
  const started = performance.now();
  console.error(`▸ ${name}`);
  const child = Bun.spawn([...argv], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    timeout: LIMIT_MS,
    killSignal: "SIGKILL",
  });
  await child.exited;
  if (child.signalCode) throw new Error(`${name} did not finish within ${LIMIT_MS / 60_000} min`);
  console.error(`✓ ${name}: ${Math.round((performance.now() - started) / 1000)} s`);
}

/** The tests themselves are judged by `test:ts`; here only what they reach counts. */
async function coverSuite(name: string, paths: readonly string[], dir: string): Promise<string> {
  const report = join(dir, `${name}.info`);
  if (!existsSync(report)) {
    const out = join(dir, name);
    const flags = ["--coverage", "--coverage-reporter=lcov", `--coverage-dir=${out}`];
    await run(`${name} tests`, [process.execPath, "test", ...flags, ...paths]);
    const written = join(out, "lcov.info");
    if (!existsSync(written)) throw new Error(`The ${name} tests wrote no coverage report`);
    renameSync(written, report);
  }
  return readFileSync(report, "utf8");
}

/** Every command typed for real (`bun run tour`), which judges the answers in a job of its own. */
async function coverTour(dir: string): Promise<string> {
  const report = join(dir, "tour.info");
  if (!existsSync(report)) {
    await run("every command, typed", [process.execPath, "tools/tour/run.ts"], {
      TOUR_LINES: report,
    });
    if (!existsSync(report)) throw new Error("The tour wrote no coverage report");
  }
  return readFileSync(report, "utf8");
}

interface LintedFile {
  readonly filePath: string;
  readonly messages: readonly {
    readonly fatal?: boolean;
    readonly line?: number;
    readonly ruleId?: string | null;
    readonly message: string;
  }[];
}

async function sonarFindings(dir: string): Promise<ReadonlyMap<string, readonly string[]>> {
  const report = join(dir, "sonar.json");
  const eslint = join(SONAR, "node_modules/.bin/eslint");
  if (!existsSync(eslint)) throw new Error("Run `bun install` in tools/assurance/sonar first");
  if (!existsSync(report)) {
    const config = join(SONAR, "eslint.config.mjs");
    await run("Sonar's rules", [eslint, "-c", config, "src", "-f", "json", "-o", report]);
  }
  const files: LintedFile[] = JSON.parse(readFileSync(report, "utf8"));
  const broken = files.find((f) => f.messages.some((m) => m.fatal));
  if (broken) throw new Error(`Sonar's rules could not read ${broken.filePath}`);
  if (files.length < sourceFiles().length) throw new Error("Sonar's rules skipped files");
  return new Map(
    files.map((f) => {
      const file = relative(ROOT, f.filePath);
      return [file, f.messages.map((m) => describeFinding(file, m))] as const;
    }),
  );
}

/** A file that no test loads is missing from every report. Its code counts as not covered. */
function neverLoaded(file: string): Lines {
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(
    readFileSync(join(ROOT, file), "utf8"),
  );
  return { covered: 0, total: js.split("\n").filter((line) => line.trim() !== "").length };
}

/** The two halves of the scorecard, which CI runs on a machine each. */
export const HALVES = ["sonar", "tests"] as const;
export type Half = (typeof HALVES)[number];

/** Measures `src/`. With `keep`, reports go to that directory and existing ones are reused. */
export async function measure(
  keep?: string,
  only?: Half,
): Promise<Measured & { readonly found: readonly string[] }> {
  if (Bun.version !== MEASURED_WITH) {
    throw new Error(`Run this with Bun ${MEASURED_WITH}: bunx bun@${MEASURED_WITH} run scorecard`);
  }
  const dir = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), "scorecard-"));
  try {
    const suites = only === "sonar" ? [] : Object.entries(SUITES);
    const [found, ...reports] = await Promise.all([
      only === "tests" ? new Map<string, readonly string[]>() : sonarFindings(dir),
      ...suites.map(([name, paths]) => coverSuite(name, paths, dir)),
      ...(only === "sonar" ? [] : [coverTour(dir)]),
    ]);
    const hits = new Map<string, Map<number, boolean>>();
    for (const report of reports) addReport(hits, report);
    const reached = lineTotals(hits);
    // Without the tests nothing is said about lines, and no lines count as all of them.
    const linesOf = (f: string) =>
      only === "sonar" ? { covered: 0, total: 0 } : (reached.get(f) ?? neverLoaded(f));
    const lines = sourceFiles().map((f) => [f, linesOf(f)] as const);
    const findings = new Map([...found].map(([file, all]) => [file, all.length] as const));
    return { findings, lines: new Map(lines), found: [...found.values()].flat() };
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}
