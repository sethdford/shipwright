/** The inputs of a fuzzing run, the same for the same seed, and the cutting down of one that fails. Pure. */

export type FuzzInputKind = "string" | "number" | "json";

const ADVERSARIAL_STRINGS: readonly string[] = [
  "",
  " ",
  "\0",
  "\r\n\r\n",
  "../../../etc/passwd",
  "..\\..\\windows\\system32",
  "a".repeat(256),
  `${"(".repeat(32)}x${")".repeat(32)}`,
  "user\u202Eadmin",
  "\uFEFF\u200B\u200C\u200D",
  '{"__proto__":{"polluted":true}}',
  `${'{"a":'.repeat(24)}1${"}".repeat(24)}`,
  "null",
  "[]",
  "{}",
  "[null]",
  "100%",
  "\u{1F600}e\u0301",
  "-0",
  "NaN",
  "Infinity",
  "-9007199254740993",
  "9007199254740993",
  "'; DROP TABLE users; --",
  "<script>alert(1)</script>",
  "http://169.254.169.254/latest/meta-data/",
];

const ADVERSARIAL_NUMBERS: readonly number[] = [
  0,
  -0,
  1,
  -1,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  Number.MAX_SAFE_INTEGER + 2,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  1e-308,
  1e308,
];

/** Deterministic Mulberry32 PRNG (pure F1, zero I/O, 100% replayable). */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mutateString(base: string, rand: () => number, seeds: readonly string[]): string {
  const op = Math.floor(rand() * 4);
  if (op === 0) {
    const pos = Math.floor(rand() * (base.length + 1));
    const ch = String.fromCharCode(Math.floor(rand() * 128));
    return `${base.slice(0, pos)}${ch}${base.slice(pos)}`;
  }
  if (op === 1 && base.length > 0) {
    const pos = Math.floor(rand() * base.length);
    return `${base.slice(0, pos)}${base.slice(pos + 1)}`;
  }
  if (op === 2 && base.length > 0) {
    return `${base}${seeds[Math.floor(rand() * seeds.length)] ?? ""}`.slice(0, 512);
  }
  return base.split("").reverse().join("");
}

const MAX_LITERALS = 64;

/**
 * The words and numbers in a piece of code, which are where it changes its mind: `if (id === "admin")`
 * is reached with "admin", and `n > 90` with the numbers around 90.
 */
export function literalsIn(code: string): readonly string[] {
  const words = [...code.matchAll(/"([^"\\\n]{1,64})"|'([^'\\\n]{1,64})'/g)].map(
    (m) => m[1] ?? m[2],
  );
  const numbers = [...code.matchAll(/(?<![\w.])\d{1,15}(?:\.\d{1,6})?(?![\w.])/g)].map(Number);
  const near = numbers.flatMap((n) => [n, n - 1, n + 1].map(String));
  return [...new Set([...words, ...near])].filter((w) => w !== undefined).slice(0, MAX_LITERALS);
}

function seedsFor(kind: FuzzInputKind, literals: readonly string[]): readonly string[] {
  const words = [...literals, ...ADVERSARIAL_STRINGS];
  if (kind === "string") return words;
  if (kind === "json")
    return words.map((s) => (s.startsWith("{") ? s : JSON.stringify({ input: s })));
  const numbers = literals.filter((l) => l !== "" && !Number.isNaN(Number(l)));
  return [...numbers, ...ADVERSARIAL_NUMBERS.map((n) => (Object.is(n, -0) ? "-0" : String(n)))];
}

/** Makes the same inputs for the same seed: the known ones first, and then changed copies of them. */
export function generateFuzzCorpus(
  kind: FuzzInputKind,
  iterations: number,
  seed = 42,
  literals: readonly string[] = [],
): readonly string[] {
  const rand = createPrng(seed);
  const seeds = seedsFor(kind, literals);
  const corpus: string[] = [];
  for (let i = 0; i < iterations; i++) {
    const pick = () => corpus[Math.floor(rand() * corpus.length)] ?? "";
    corpus.push(seeds[i] ?? mutateString(pick(), rand, seeds));
  }
  return corpus;
}

/** Delta-debugging shrinker: reduces a failing string input to a minimal crashing reproducer. */
export async function shrinkFailingInput(
  failingInput: string,
  fails: (candidate: string) => boolean | Promise<boolean>,
  maxSteps = 200,
): Promise<string> {
  let best = failingInput;
  let steps = 0;
  let chunk = Math.max(1, Math.floor(best.length / 2));
  while (chunk >= 1 && best.length > 1 && steps < maxSteps) {
    let shrunk = false;
    for (let i = 0; i < best.length && steps < maxSteps; i += chunk) {
      const candidate = `${best.slice(0, i)}${best.slice(i + chunk)}`;
      steps++;
      if (candidate.length < best.length && (await fails(candidate))) {
        best = candidate;
        shrunk = true;
        break;
      }
    }
    if (!shrunk) chunk = Math.floor(chunk / 2);
  }
  return best;
}
