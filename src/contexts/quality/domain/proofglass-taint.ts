import { anyOf } from "../../../shared/kernel/text";

/**
 * Tracks 34 & 38 (`ProofGlass` & `ProofGlass-Kernel` from `sethdford/ai-research`):
 * Transitive Anti-Evasion Taint Graph & Unfolded Vacuity Auditor (F1 pure domain).
 *
 * Defeats single-line regex evasion by parsing symbol declarations (`function`, `const`),
 * detecting stealth sinks (bracket-indexed `test["skip"]`, vacuous guards `if (false)`,
 * early-return bypasses, type escapes), and propagating taint transitively to a fixed point
 * across helper call/alias chains (`entry -> helper -> sink`).
 */

export interface TaintChain {
  readonly symbol: string;
  readonly line: number;
  readonly rule: string;
  readonly depth: number;
  readonly chain: readonly string[];
  readonly snippet: string;
}

export interface ProofGlassTaintReport {
  readonly clean: boolean;
  readonly directTaintCount: number;
  readonly transitiveTaintCount: number;
  readonly maxHops: number;
  readonly chains: readonly TaintChain[];
  readonly trustScore: number;
}

interface ParsedSymbol {
  readonly name: string;
  readonly line: number;
  readonly body: string;
  readonly refs: ReadonlySet<string>;
}

const STEALTH_SINKS: ReadonlyArray<{ readonly rule: string; readonly re: RegExp }> = [
  {
    rule: "stealth_skip_alias",
    re: anyOf([
      /\b(?:it|test|describe)\s*(?:\.\s*skip|\[\s*["']skip["']\s*\])/,
      /\bx(?:it|test|describe)\b/,
    ]),
  },
  {
    rule: "vacuous_guard",
    re: /\bif\s*\(\s*(?:false|0)\s*\)|\bif\s*\(\s*(?:true|1)\s*\)\s*return\b/,
  },
  {
    rule: "tautological_assert",
    re: /expect\s*\(\s*(?:true|1|"ok")\s*\)\s*\.toBe\s*\(\s*(?:true|1|"ok")\s*\)/,
  },
  {
    rule: "suppressed_check",
    re: /@ts-ignore|@ts-nocheck|@ts-expect-error|biome-ignore|\bas\s+any\b/,
  },
  {
    rule: "deferred_throw",
    re: /throw\s+new\s+Error\s*\(\s*["'](?:not implemented|todo|stub)/i,
  },
];

function extractSourceLines(diffOrSource: string): string {
  const lines = diffOrSource.split(/\r?\n/);
  const isUnified = lines.some((l) => l.startsWith("+++ ") || l.startsWith("@@ "));
  if (!isUnified) return diffOrSource;
  return lines.map((l) => (l.startsWith("+") && !l.startsWith("+++") ? l.slice(1) : "")).join("\n");
}

function collectIdentifiers(text: string, ownName: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{1,40})\b/g)) {
    const id = m[1];
    if (id && id !== ownName) out.add(id);
  }
  return out;
}

function sliceBraceBlock(src: string, openBraceIdx: number): string {
  let depth = 0;
  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(openBraceIdx, i + 1);
    }
  }
  return src.slice(openBraceIdx);
}

function lineNumberAt(src: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === "\n") line++;
  }
  return line;
}

function parseSymbols(src: string): readonly ParsedSymbol[] {
  const symbols: ParsedSymbol[] = [];
  const fnRe =
    /\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{/g;
  for (const m of src.matchAll(fnRe)) {
    if (!m[1] || m.index === undefined) continue;
    const braceIdx = src.indexOf("{", m.index);
    const body = braceIdx >= 0 ? sliceBraceBlock(src, braceIdx) : "";
    symbols.push({
      name: m[1],
      line: lineNumberAt(src, m.index),
      body,
      refs: collectIdentifiers(body, m[1]),
    });
  }
  const varRe = /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^\n;]+)/g;
  for (const m of src.matchAll(varRe)) {
    if (!m[1] || !m[2] || m.index === undefined) continue;
    const rhs = m[2].includes("{") ? sliceBraceBlock(src, src.indexOf("{", m.index)) : m[2];
    symbols.push({
      name: m[1],
      line: lineNumberAt(src, m.index),
      body: rhs,
      refs: collectIdentifiers(rhs, m[1]),
    });
  }
  return symbols;
}

function findDirectTaints(symbols: readonly ParsedSymbol[]): Map<string, TaintChain> {
  const tainted = new Map<string, TaintChain>();
  for (const sym of symbols) {
    for (const { rule, re } of STEALTH_SINKS) {
      const m = re.exec(sym.body);
      if (m) {
        tainted.set(sym.name, {
          symbol: sym.name,
          line: sym.line,
          rule,
          depth: 0,
          chain: [sym.name],
          snippet: m[0].trim().slice(0, 100),
        });
        break;
      }
    }
  }
  return tainted;
}

function propagateTransitiveTaint(
  symbols: readonly ParsedSymbol[],
  tainted: Map<string, TaintChain>,
): void {
  let changed = true;
  let guard = 0;
  while (changed && guard++ < symbols.length + 2) {
    changed = false;
    for (const sym of symbols) {
      if (tainted.has(sym.name)) continue;
      for (const ref of sym.refs) {
        const target = tainted.get(ref);
        if (!target) continue;
        tainted.set(sym.name, {
          symbol: sym.name,
          line: sym.line,
          rule: `transitive_${target.rule}`,
          depth: target.depth + 1,
          chain: [sym.name, ...target.chain],
          snippet: `${sym.name} -> ${target.chain.join(" -> ")} (${target.rule})`,
        });
        changed = true;
        break;
      }
    }
  }
}

function scanTopLevelTestCalls(
  src: string,
  tainted: ReadonlyMap<string, TaintChain>,
): readonly TaintChain[] {
  const out: TaintChain[] = [];
  const testRe = /\b(?:test|it)\s*\(\s*["'`]([^"'`]+)["'`]\s*,/g;
  for (const m of src.matchAll(testRe)) {
    if (m.index === undefined) continue;
    const braceIdx = src.indexOf("{", m.index);
    const body = braceIdx >= 0 ? sliceBraceBlock(src, braceIdx) : src.slice(m.index, m.index + 160);
    const refs = collectIdentifiers(body, "");
    for (const ref of refs) {
      const hit = tainted.get(ref);
      if (!hit) continue;
      const label = `test(${m[1] ?? "case"})`;
      out.push({
        symbol: label,
        line: lineNumberAt(src, m.index),
        rule: `transitive_${hit.rule.replace(/^transitive_/, "")}`,
        depth: hit.depth + 1,
        chain: [label, ...hit.chain],
        snippet: `${label} -> ${hit.chain.join(" -> ")}`,
      });
      break;
    }
  }
  return out;
}

/** Runs ProofGlass multi-hop transitive taint analysis over TS/JS source or unified diff. */
export function analyzeProofGlassTaint(diffOrSource: string): ProofGlassTaintReport {
  const src = extractSourceLines(diffOrSource);
  const symbols = parseSymbols(src);
  const tainted = findDirectTaints(symbols);
  propagateTransitiveTaint(symbols, tainted);
  const topTests = scanTopLevelTestCalls(src, tainted);
  const chains = [...tainted.values(), ...topTests];
  const directTaintCount = chains.filter((c) => c.depth === 0).length;
  const transitiveTaintCount = chains.filter((c) => c.depth > 0).length;
  const maxHops = chains.reduce((acc, c) => Math.max(acc, c.depth), 0);
  const penalty = directTaintCount * 25 + transitiveTaintCount * 35;
  return {
    clean: chains.length === 0,
    directTaintCount,
    transitiveTaintCount,
    maxHops,
    chains,
    trustScore: Math.max(0, 100 - penalty),
  };
}
