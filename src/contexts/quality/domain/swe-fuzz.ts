/**
 * Fuzzing of one function (`SWE-Fuzz`, arXiv:2612.11350), pure and repeatable by its seed. It makes hostile
 * inputs, from known ones and from the literals of the code itself, and calls the function with them. It
 * reports each crash, or the first input on which a new version answers differently from the old one, and
 * cuts the input down to the shortest that still shows it.
 */
import { type FuzzInputKind, generateFuzzCorpus, shrinkFailingInput } from "./fuzz-corpus";

export interface FuzzFinding {
  readonly iteration: number;
  readonly seed: number;
  readonly kind: "crash" | "divergence" | "hang";
  readonly rawInput: string;
  readonly minimizedInput: string;
  readonly error: string;
  readonly originalLength: number;
  readonly minimizedLength: number;
}

export interface FuzzCampaignReport {
  readonly schema: 1;
  readonly targetName: string;
  readonly mode: "crash" | "differential";
  readonly seed: number;
  readonly iterations: number;
  readonly uniqueCrashes: number;
  readonly findings: readonly FuzzFinding[];
  readonly verdict: "PASS" | "CRASH_FOUND";
}

function buildFuzzFinding(
  iteration: number,
  seed: number,
  kind: FuzzFinding["kind"],
  rawInput: string,
  minimizedInput: string,
  error: string,
): FuzzFinding {
  return {
    iteration,
    seed,
    kind,
    rawInput,
    minimizedInput,
    error,
    originalLength: rawInput.length,
    minimizedLength: minimizedInput.length,
  };
}

function buildFuzzReport(
  targetName: string,
  mode: "crash" | "differential",
  seed: number,
  iterations: number,
  findings: readonly FuzzFinding[],
): FuzzCampaignReport {
  return {
    schema: 1,
    targetName,
    mode,
    seed,
    iterations,
    uniqueCrashes: findings.length,
    findings,
    verdict: findings.length === 0 ? "PASS" : "CRASH_FOUND",
  };
}

export type FuzzTarget = (input: unknown) => unknown;

export interface FuzzOptions {
  readonly kind?: FuzzInputKind;
  readonly iterations?: number;
  readonly seed?: number;
  /** Words and numbers of the code under test, see `literalsIn`. */
  readonly literals?: readonly string[];
}

/** What the function gets for an input, or null for text that is no JSON and so no case at all. */
function argumentOf(kind: FuzzInputKind, input: string): { readonly value: unknown } | null {
  if (kind === "string") return { value: input };
  if (kind === "number") return { value: Number(input) };
  try {
    return { value: JSON.parse(input) };
  } catch {
    return null;
  }
}

const settings = (opts: FuzzOptions) => {
  const { kind = "string", iterations = 150, seed = 42, literals } = opts;
  return { kind, iterations, seed, corpus: generateFuzzCorpus(kind, iterations, seed, literals) };
};

/** What the language throws when code did something it can't. Any other error is a deliberate refusal. */
const LANGUAGE_ERRORS = ["TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError"];

interface Crash {
  readonly message: string;
  /** The place in the code that threw, so that one bug is reported once. */
  readonly place: string;
}

function crashOf(e: unknown): Crash | null {
  if (!(e instanceof Error) || !LANGUAGE_ERRORS.includes(e.name)) return null;
  const place = e.stack?.split("\n").find((line) => /:\d+:\d+\)?$/.test(line));
  return { message: `${e.name}: ${e.message}`, place: `${e.name} ${place ?? e.message}` };
}

/** Looks for inputs on which the function crashes. An error that the code throws itself is an answer. */
export async function runCrashFuzz(
  targetName: string,
  target: FuzzTarget,
  opts: FuzzOptions = {},
): Promise<FuzzCampaignReport> {
  const { kind, iterations, seed, corpus } = settings(opts);
  const crashOn = async (input: string): Promise<Crash | null> => {
    const argument = argumentOf(kind, input);
    if (!argument) return null;
    try {
      await target(argument.value);
      return null;
    } catch (e) {
      return crashOf(e);
    }
  };
  const seen = new Set<string>();
  const findings: FuzzFinding[] = [];
  for (const [i, input] of corpus.entries()) {
    const crash = await crashOn(input);
    if (!crash || seen.has(crash.place)) continue;
    seen.add(crash.place);
    const same = async (c: string) => (await crashOn(c))?.place === crash.place;
    const small = await shrinkFailingInput(input, same);
    findings.push(buildFuzzFinding(i + 1, seed, "crash", input, small, crash.message));
  }
  return buildFuzzReport(targetName, "crash", seed, iterations, findings);
}

/** A path parser with a planted bug: a lone percent sign is no escape. */
const plantedBug = (input: unknown) => decodeURIComponent(String(input)).split("/");

export const fuzzSelfTest = (options: FuzzOptions): Promise<FuzzCampaignReport> =>
  runCrashFuzz("plantedBug", plantedBug, options);

type Show = (value: unknown) => string;

async function answerOf(target: FuzzTarget, value: unknown, show: Show): Promise<string> {
  try {
    return show(await target(value));
  } catch (e) {
    const what = e instanceof Error ? `${e.name}: ${e.message}` : show(e);
    return `throws ${what}`;
  }
}

/**
 * Finds an input on which the new version answers differently from the old one, errors included. An old
 * version that does not agree with itself (time, random numbers) says nothing about the new one.
 */
export async function runDifferentialFuzz(
  targetName: string,
  before: FuzzTarget,
  after: FuzzTarget,
  opts: FuzzOptions & { readonly show?: Show } = {},
): Promise<FuzzCampaignReport> {
  const { kind, iterations, seed, corpus } = settings(opts);
  const show = opts.show ?? ((value) => JSON.stringify(value) ?? String(value));
  const differenceOn = async (input: string): Promise<string | null> => {
    const ask = async (version: FuzzTarget) => {
      // Each call gets a value of its own, because a function may change what it is given.
      const argument = argumentOf(kind, input);
      return argument ? answerOf(version, argument.value, show) : "";
    };
    const [old, now] = [await ask(before), await ask(after)];
    if (old === now || (await ask(before)) !== old) return null;
    return `before: ${old}, now: ${now}`;
  };
  for (const [i, input] of corpus.entries()) {
    if (!(await differenceOn(input))) continue;
    const small = await shrinkFailingInput(input, async (c) => (await differenceOn(c)) !== null);
    const said = (await differenceOn(small)) ?? "";
    const finding = buildFuzzFinding(i + 1, seed, "divergence", input, small, said);
    return buildFuzzReport(targetName, "differential", seed, iterations, [finding]);
  }
  return buildFuzzReport(targetName, "differential", seed, iterations, []);
}

/** The report of a function that never came back from `input`. */
export function hangReport(
  { targetName, mode, seed, iterations }: Omit<FuzzCampaignReport, "findings" | "verdict">,
  input: string,
  seconds: number,
): FuzzCampaignReport {
  const said = `no answer within ${seconds} s`;
  const finding = buildFuzzFinding(0, seed, "hang", input, input, said);
  return buildFuzzReport(targetName, mode, seed, iterations, [finding]);
}

/** A test that fails until the crash is fixed. `name` is the export to import. */
export function emitFuzzRegressionTest(
  name: string,
  finding: FuzzFinding,
  kind: FuzzInputKind = "string",
): string {
  const text = JSON.stringify(finding.minimizedInput);
  const argument = { string: text, number: `Number(${text})`, json: `JSON.parse(${text})` }[kind];
  return [
    `// Found by \`shipwright fuzz\` (seed ${finding.seed}): ${finding.error.split("\n")[0]}`,
    `test("${name} does not crash on a hostile input", async () => {`,
    `  await ${name}(${argument});`,
    "});",
  ].join("\n");
}
