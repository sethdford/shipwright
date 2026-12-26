/** `shipwright fuzz`: hostile inputs for one function of the project, on its own or against an old version. */
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { type FuzzInputKind, generateFuzzCorpus } from "../domain/fuzz-corpus";
import { emitFuzzRegressionTest, type FuzzCampaignReport, fuzzSelfTest } from "../domain/swe-fuzz";

export interface FuzzIO {
  out(text: string): void;
  err(text: string): void;
}

export interface FuzzRequest {
  /** The file as the person named it, and the function that it exports. */
  readonly file: string;
  readonly name: string;
  /** The commit, branch or tag whose version must answer the same. */
  readonly against?: string;
  readonly kind: FuzzInputKind;
  readonly iterations: number;
  readonly seed: number;
  readonly timeoutS: number;
}

export interface FuzzPort {
  /** Runs the function in a process of its own, without this process's secrets. */
  run(request: FuzzRequest): Promise<Result<FuzzCampaignReport, AdapterError>>;
}

const HELP_TEXT = [
  "shipwright fuzz — Find inputs that crash a function or change its answers",
  "",
  "USAGE",
  "  shipwright fuzz run <file> <function> [--against <git ref>] [options]",
  "  shipwright fuzz corpus [options]      Print the inputs",
  "  shipwright fuzz self-test [options]   Find a planted bug",
  "",
  "The function gets one argument. It is really called, so choose one that writes and sends nothing.",
  "With --against, it must answer every input as the version of that commit did, errors included.",
  "",
  "OPTIONS",
  "  --kind string|number|json   What the function takes (default: string)",
  "  --iterations <n>            Number of inputs (default: 500 for run, 80 otherwise)",
  "  --seed <n>                  The same seed makes the same inputs (default: 42)",
  "  --timeout <seconds>         For all of them together (default: 60)",
  "  --json                      Machine-readable output",
  "",
  "EXIT CODES",
  "  0  Nothing found",
  "  1  It could not run",
  "  2  A crash, a different answer or an input without an answer was found",
].join("\n");

interface FuzzArgs {
  readonly sub: string;
  readonly names: readonly string[];
  readonly json: boolean;
  readonly options: ReadonlyMap<string, string>;
}

const VALUE_FLAGS = ["--kind", "--iterations", "--seed", "--timeout", "--against"];
const KINDS: readonly FuzzInputKind[] = ["string", "number", "json"];
const MOST = 1_000_000;

function splitArgs(args: readonly string[]): Result<FuzzArgs, string> {
  const [sub = "help", ...rest] = args;
  const names: string[] = [];
  const options = new Map<string, string>();
  const words = rest.values();
  for (const word of words) {
    if (word === "--json") continue;
    if (VALUE_FLAGS.includes(word)) {
      const { value } = words.next();
      if (!value) return err(`${word} needs a value`);
      options.set(word, value);
    } else if (word.startsWith("-")) return err(`Unknown option: ${word}`);
    else names.push(word);
  }
  return ok({ sub, names, options, json: rest.includes("--json") });
}

/** The flag's value, or `usual` when it was not given. Anything but digits in range is refused. */
function wholeNumber(
  options: ReadonlyMap<string, string>,
  flag: string,
  usual: number,
  least: number,
): Result<number, string> {
  const text = options.get(flag);
  if (text === undefined) return ok(usual);
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (Number.isSafeInteger(n) && n >= least && n <= MOST) return ok(n);
  return err(`${flag} must be a whole number from ${least} to ${MOST}, not "${text}"`);
}

function requestFrom({ sub, names, options }: FuzzArgs): Result<FuzzRequest, string> {
  const asked = options.get("--kind") ?? "string";
  const kind = KINDS.find((k) => k === asked);
  if (!kind) return err(`--kind must be one of ${KINDS.join(", ")}, not "${asked}"`);
  const iterations = wholeNumber(options, "--iterations", sub === "run" ? 500 : 80, 1);
  if (!iterations.ok) return iterations;
  const seed = wholeNumber(options, "--seed", 42, 0);
  if (!seed.ok) return seed;
  const timeoutS = wholeNumber(options, "--timeout", 60, 1);
  if (!timeoutS.ok) return timeoutS;
  const [file = "", name = ""] = names;
  const against = options.get("--against");
  return ok({
    file,
    name,
    kind,
    iterations: iterations.value,
    seed: seed.value,
    timeoutS: timeoutS.value,
    ...(against ? { against } : {}),
  });
}

type FuzzTelemetryStore = {
  readonly home: string;
  readText(p: string): Promise<string | null>;
  writeText(p: string, c: string): Promise<void>;
};

async function recordFuzzTelemetry(ws: FuzzTelemetryStore, crashes: number): Promise<void> {
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    fuzzRuns: (Number(prev.fuzzRuns ?? 0) || 0) + 1,
    crashesMinimized: (Number(prev.crashesMinimized ?? 0) || 0) + crashes,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

const HEADLINES = {
  crash: "It crashes on",
  divergence: "It answers differently on",
  hang: "It never answers",
} as const;

function show(report: FuzzCampaignReport, tests: readonly string[], json: boolean): string {
  if (json) return `${JSON.stringify({ ...report, regressionTests: tests }, null, 2)}\n`;
  const { targetName, iterations, seed, findings } = report;
  if (findings.length === 0)
    return `✓ ${targetName}: nothing found with ${iterations} inputs (seed ${seed})\n`;
  const lines = findings.flatMap((f) => [
    `  ${HEADLINES[f.kind]} ${JSON.stringify(f.minimizedInput)}`,
    `    ${f.error}`,
  ]);
  const fix = tests.length > 0 ? ["", "Tests that fail until it is fixed:", "", ...tests] : [];
  const headline = `✗ ${targetName}: ${findings.length} found (seed ${seed})`;
  return [headline, ...lines, ...fix, ""].join("\n");
}

export interface FuzzDeps {
  readonly port: FuzzPort;
  readonly store: FuzzTelemetryStore;
}

async function campaign(
  sub: string,
  request: FuzzRequest,
  { port }: FuzzDeps,
): Promise<Result<FuzzCampaignReport, string>> {
  if (sub === "self-test") return ok(await fuzzSelfTest(request));
  if (!request.file || !request.name)
    return err("Name a file and the function that it exports: fuzz run src/parse.ts parse");
  const report = await port.run(request);
  return report.ok ? report : err(report.error.message);
}

function printCorpus({ kind, iterations, seed }: FuzzRequest, json: boolean, io: FuzzIO): void {
  const corpus = generateFuzzCorpus(kind, iterations, seed);
  const payload = { schema: 1, kind, seed, count: corpus.length, corpus };
  const lines = corpus.map((input) => JSON.stringify(input)).join("\n");
  io.out(json ? `${JSON.stringify(payload, null, 2)}\n` : `${lines}\n`);
}

/** Runs `shipwright fuzz <run|corpus|self-test>`. */
export async function runFuzzCommand(
  args: readonly string[],
  io: FuzzIO,
  deps: () => FuzzDeps,
): Promise<number> {
  const refuse = (why: string): number => {
    io.err(`✗ ${why}\n`);
    return 1;
  };
  const split = splitArgs(args);
  if (["help", "--help", "-h"].includes(args[0] ?? "help") || args.includes("--help")) {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (!split.ok) return refuse(split.error);
  const { sub, json } = split.value;
  if (!["run", "corpus", "self-test"].includes(sub)) {
    return refuse(`Unknown fuzz subcommand: ${sub}\n\n${HELP_TEXT}`);
  }
  const request = requestFrom(split.value);
  if (!request.ok) return refuse(request.error);
  if (sub === "corpus") {
    printCorpus(request.value, json, io);
    return 0;
  }
  const report = await campaign(sub, request.value, deps());
  if (!report.ok) return refuse(report.error);
  const { findings, verdict, targetName } = report.value;
  await recordFuzzTelemetry(deps().store, findings.length);
  const tests = findings
    .filter((f) => f.kind === "crash")
    .map((f) => emitFuzzRegressionTest(targetName, f, request.value.kind));
  io.out(show(report.value, tests, json));
  return verdict === "PASS" ? 0 : 2;
}
