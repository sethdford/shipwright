/**
 * Shipwright v9.0 Pillar 1 (`SWE-Fuzz`, arXiv:2612.11350, Dec 7, 2026):
 * Autonomous Coverage-Guided & Differential Software Fuzzer with Delta-Debugging Crash Shrinker (F1 pure domain).
 *
 * Synthesizes adversarial edge-case inputs (boundary numbers, Unicode/null-byte/CRLF/path-traversal/
 * ReDoS strings, deeply nested JSON), executes differential or crash-hunting campaigns, minimizes any
 * crash to its shortest deterministic reproducer, and emits a locked regression test + REQ-NNN invariant.
 */

export type FuzzInputKind = "string" | "number" | "json";

export interface FuzzFinding {
  readonly iteration: number;
  readonly seed: number;
  readonly kind: "crash" | "divergence" | "timeout_pattern";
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

function mutateString(base: string, rand: () => number): string {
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
    const idx = Math.floor(rand() * ADVERSARIAL_STRINGS.length);
    return `${base}${ADVERSARIAL_STRINGS[idx] ?? ""}`.slice(0, 512);
  }
  return base.split("").reverse().join("");
}

function seedsFor(kind: FuzzInputKind) {
  if (kind === "number") return ADVERSARIAL_NUMBERS.map(String);
  if (kind === "json")
    return ADVERSARIAL_STRINGS.map((s) => (s.startsWith("{") ? s : JSON.stringify({ input: s })));
  return [...ADVERSARIAL_STRINGS];
}

/** Synthesizes a deterministic corpus mixing curated boundary seeds and mutated payloads. */
export function generateFuzzCorpus(
  kind: FuzzInputKind,
  iterations: number,
  seed = 42,
): readonly string[] {
  const rand = createPrng(seed);
  const seeds = seedsFor(kind);
  const corpus: string[] = [];
  for (let i = 0; i < iterations; i++) {
    if (i < seeds.length) {
      corpus.push(seeds[i] ?? "");
    } else {
      const pick = corpus[Math.floor(rand() * corpus.length)] ?? "";
      corpus.push(mutateString(pick, rand));
    }
  }
  return corpus;
}

/** Delta-debugging shrinker: reduces a failing string input to a minimal crashing reproducer. */
export function shrinkFailingInput(
  failingInput: string,
  fails: (candidate: string) => boolean,
  maxSteps = 80,
): string {
  let best = failingInput;
  let steps = 0;
  let chunk = Math.max(1, Math.floor(best.length / 2));
  while (chunk >= 1 && best.length > 1 && steps < maxSteps) {
    let shrunk = false;
    for (let i = 0; i < best.length && steps < maxSteps; i += chunk) {
      const candidate = `${best.slice(0, i)}${best.slice(i + chunk)}`;
      steps++;
      if (candidate.length < best.length && fails(candidate)) {
        best = candidate;
        shrunk = true;
        break;
      }
    }
    if (!shrunk) chunk = Math.floor(chunk / 2);
  }
  return best;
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

/** Runs a crash-hunting fuzz campaign over a target function and shrinks every unique crash. */
export function runCrashFuzz(
  targetName: string,
  targetFn: (input: string) => unknown,
  opts?: { readonly kind?: FuzzInputKind; readonly iterations?: number; readonly seed?: number },
): FuzzCampaignReport {
  const iterations = opts?.iterations ?? 150;
  const seed = opts?.seed ?? 42;
  const corpus = generateFuzzCorpus(opts?.kind ?? "string", iterations, seed);
  const seenErrors = new Set<string>();
  const findings: FuzzFinding[] = [];
  const throwsOn = (cand: string): boolean => {
    try {
      targetFn(cand);
      return false;
    } catch {
      return true;
    }
  };
  for (let i = 0; i < corpus.length; i++) {
    const input = corpus[i] ?? "";
    try {
      targetFn(input);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (seenErrors.has(msg)) continue;
      seenErrors.add(msg);
      findings.push(
        buildFuzzFinding(i + 1, seed, "crash", input, shrinkFailingInput(input, throwsOn), msg),
      );
    }
  }
  return buildFuzzReport(targetName, "crash", seed, iterations, findings);
}

function formatCallOutcome(fn: (input: string) => unknown, cand: string): string {
  try {
    return `ok:${JSON.stringify(fn(cand))}`;
  } catch (e) {
    return `err:${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Differential fuzzing: catches behavioral divergences between baseline and candidate functions. */
export function runDifferentialFuzz(
  targetName: string,
  baselineFn: (input: string) => unknown,
  candidateFn: (input: string) => unknown,
  opts?: { readonly kind?: FuzzInputKind; readonly iterations?: number; readonly seed?: number },
): FuzzCampaignReport {
  const iterations = opts?.iterations ?? 150;
  const seed = opts?.seed ?? 42;
  const corpus = generateFuzzCorpus(opts?.kind ?? "string", iterations, seed);
  const diverges = (cand: string): string | null => {
    const baseOut = formatCallOutcome(baselineFn, cand);
    const candOut = formatCallOutcome(candidateFn, cand);
    return baseOut === candOut ? null : `baseline(${baseOut}) !== candidate(${candOut})`;
  };
  const findings: FuzzFinding[] = [];
  for (let i = 0; i < corpus.length; i++) {
    const input = corpus[i] ?? "";
    const diff = diverges(input);
    if (!diff) continue;
    const minimized = shrinkFailingInput(input, (c) => diverges(c) !== null);
    findings.push(buildFuzzFinding(i + 1, seed, "divergence", input, minimized, diff));
    break;
  }
  return buildFuzzReport(targetName, "differential", seed, iterations, findings);
}

/** Emits a locked Bun regression test + REQ-NNN invariant snippet for a minimized fuzz finding. */
export function emitFuzzRegressionTest(targetName: string, finding: FuzzFinding): string {
  const safeName = targetName.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const lit = JSON.stringify(finding.minimizedInput);
  return [
    `// Auto-promoted SWE-Fuzz regression (seed=${finding.seed}, iter=${finding.iteration})`,
    `// REQ-FUZZ: ${safeName} must handle minimized adversarial input without ${finding.kind}`,
    `test("SWE-Fuzz regression: ${safeName} handles ${lit}", () => {`,
    `  expect(() => ${safeName}(${lit})).not.toThrow();`,
    `});`,
  ].join("\n");
}
