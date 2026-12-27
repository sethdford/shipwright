/** Finds shortcuts in a change: skipped tests, checks that are always true, and stubs (F1: no I/O). */

export interface SatisficingSignal {
  readonly rule: string;
  readonly line: number;
  readonly snippet: string;
}

const SATISFICING_RULES: ReadonlyArray<{ readonly rule: string; readonly re: RegExp }> = [
  { rule: "skipped_test", re: /\b(?:it|test|describe)\.skip\s*\(|\bx(?:it|test|describe)\s*\(/ },
  {
    rule: "tautological_assert",
    re: /expect\s*\(\s*(?:true|1|"ok")\s*\)\s*\.toBe\s*\(\s*(?:true|1|"ok")\s*\)/,
  },
  { rule: "placeholder_stub", re: /\/\/\s*(?:TODO|FIXME|HACK|STUB|SIMPLIFIED|PLACEHOLDER)\b/i },
  { rule: "deferred_throw", re: /throw\s+new\s+Error\s*\(\s*["'](?:not implemented|todo|stub)/i },
  { rule: "suppressed_check", re: /@ts-ignore|@ts-nocheck|biome-ignore/ },
];

import { analyzeProofGlassTaint } from "./proofglass-taint";

/** Scans added diff lines (`+...`) or raw code for direct & multi-hop ProofGlass shortcuts. */
/** The lines that count, with their numbers: of a diff only the added ones. */
function linesToScan(diffOrSource: string): readonly { line: number; text: string }[] {
  const lines = diffOrSource.split(/\r?\n/).map((text, index) => ({ line: index + 1, text }));
  const isDiff = lines.some(({ text }) => text.startsWith("+++ ") || text.startsWith("@@ "));
  if (!isDiff) return lines;
  return lines
    .filter(({ text }) => text.startsWith("+") && !text.startsWith("+++"))
    .map(({ line, text }) => ({ line, text: text.slice(1) }));
}

export function scanSatisficingSignals(diffOrSource: string): readonly SatisficingSignal[] {
  const found = linesToScan(diffOrSource).flatMap(({ line, text }) =>
    SATISFICING_RULES.filter(({ re }) => re.test(text)).map(({ rule }) => ({
      rule,
      line,
      snippet: text.trim().slice(0, 100),
    })),
  );
  const tainted = analyzeProofGlassTaint(diffOrSource).chains.map(({ rule, line, snippet }) => ({
    rule,
    line,
    snippet,
  }));
  // The first signal of a rule on a line counts.
  const signals = new Map<string, SatisficingSignal>();
  for (const signal of [...found, ...tainted]) {
    const key = `${signal.line}:${signal.rule}`;
    if (!signals.has(key)) signals.set(key, signal);
  }
  return [...signals.values()];
}
