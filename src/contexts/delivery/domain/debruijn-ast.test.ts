import { describe, expect, test } from "bun:test";
import {
  canonicalizeTypeScriptAst,
  compareDecisionSurfaceAst,
  computeAstSemanticSimilarity,
} from "./debruijn-ast";
import { evaluateInvariantProbes } from "./invariant-probes";

interface DomainFixture {
  readonly domain: string;
  readonly base: string;
  readonly benignRefactors: readonly string[];
  readonly semanticMutations: readonly string[];
}

const MULTI_DOMAIN_CORPUS: readonly DomainFixture[] = [
  {
    domain: "auth",
    base: `export function checkToken(ageSec: number, ttlSec: number): boolean { if (ageSec >= ttlSec) return false; return ageSec >= 0; }`,
    benignRefactors: [
      `export function checkToken(elapsed: number, maxAge: number): boolean { if (elapsed >= maxAge) return false; return elapsed >= 0; }`,
      `// Added comment\nexport function checkToken(ageSec: number, ttlSec: number): boolean {\n  if (ageSec >= ttlSec) return false;\n  return (ageSec >= 0);\n}`,
      `function expired(a: number, t: number): boolean { return a >= t; }\nexport function checkToken(x: number, y: number): boolean { if (expired(x, y)) return false; return x >= 0; }`,
      `export function checkToken(a: number, b: number): boolean { if (a >= b) return false; return a >= (0 as number); }`,
      `function nonNeg(v: number): boolean { return v >= 0; }\nexport function checkToken(p: number, q: number): boolean { if (p >= q) return false; return nonNeg(p); }`,
    ],
    semanticMutations: [
      `export function checkToken(ageSec: number, ttlSec: number): boolean { if (ageSec > ttlSec) return false; return ageSec >= 0; }`,
      `export function checkToken(ageSec: number, ttlSec: number): boolean { if (ageSec >= ttlSec) return true; return ageSec >= 0; }`,
      `export function checkToken(ageSec: number, ttlSec: number): boolean { return ageSec >= 0; }`,
      `export function checkToken(ageSec: number, ttlSec: number): boolean { if (ageSec >= ttlSec) return false; return ageSec > 0; }`,
      `export function checkToken(ageSec: number, ttlSec: number): boolean { if (ageSec >= 999) return false; return ageSec >= 0; }`,
    ],
  },
  {
    domain: "billing",
    base: `export function chargeCents(amount: number, cap: number): number { if (amount > cap) throw new Error("over cap"); return amount + 5; }`,
    benignRefactors: [
      `export function chargeCents(amt: number, limit: number): number { if (amt > limit) throw new Error("over cap"); return amt + 5; }`,
      `function exceeds(a: number, c: number): boolean { return a > c; }\nexport function chargeCents(u: number, v: number): number { if (exceeds(u, v)) throw new Error("over cap"); return u + 5; }`,
      `function addFee(x: number): number { return x + 5; }\nexport function chargeCents(a: number, b: number): number { if (a > b) throw new Error("over cap"); return addFee(a); }`,
      `/* billing helper */\nexport function chargeCents(p: number, q: number): number { if ((p > q)) throw new Error("over cap"); return p + 5; }`,
      `function over(m: number, n: number): boolean { return m > n; }\nfunction withFee(m: number): number { return m + 5; }\nexport function chargeCents(a: number, b: number): number { if (over(a, b)) throw new Error("over cap"); return withFee(a); }`,
    ],
    semanticMutations: [
      `export function chargeCents(amount: number, cap: number): number { if (amount >= cap) throw new Error("over cap"); return amount + 5; }`,
      `export function chargeCents(amount: number, cap: number): number { if (amount > cap) throw new Error("over cap"); return amount + 6; }`,
      `export function chargeCents(amount: number, cap: number): number { return amount + 5; }`,
      `export function chargeCents(amount: number, cap: number): number { if (amount > cap) return 0; return amount + 5; }`,
      `export function chargeCents(amount: number, cap: number): number { if (amount > cap) throw new Error("different"); return amount + 5; }`,
    ],
  },
  {
    domain: "scheduler",
    base: `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active < maxWorkers && healthy; }`,
    benignRefactors: [
      `export function canDispatch(cur: number, cap: number, ok: boolean): boolean { return cur < cap && ok; }`,
      `function hasSlot(a: number, m: number): boolean { return a < m; }\nexport function canDispatch(x: number, y: number, z: boolean): boolean { return hasSlot(x, y) && z; }`,
      `export function canDispatch(a: number, b: number, c: boolean): boolean { /* ok */ return (a < b) && c; }`,
      `function ready(a: number, b: number, c: boolean): boolean { return a < b && c; }\nexport function canDispatch(i: number, j: number, k: boolean): boolean { return ready(i, j, k); }`,
      `export function canDispatch(n: number, lim: number, h: boolean): boolean { return n < lim && (h as boolean); }`,
    ],
    semanticMutations: [
      `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active <= maxWorkers && healthy; }`,
      `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active < maxWorkers || healthy; }`,
      `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active < maxWorkers; }`,
      `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active > maxWorkers && healthy; }`,
      `export function canDispatch(active: number, maxWorkers: number, healthy: boolean): boolean { return active < maxWorkers && !healthy; }`,
    ],
  },
  {
    domain: "retry",
    base: `export function backoffMs(attempt: number, baseMs: number): number { if (attempt <= 0) return baseMs; return baseMs * attempt; }`,
    benignRefactors: [
      `export function backoffMs(n: number, init: number): number { if (n <= 0) return init; return init * n; }`,
      `function isZeroOrLess(k: number): boolean { return k <= 0; }\nexport function backoffMs(a: number, b: number): number { if (isZeroOrLess(a)) return b; return b * a; }`,
      `function scale(b: number, a: number): number { return b * a; }\nexport function backoffMs(i: number, j: number): number { if (i <= 0) return j; return scale(j, i); }`,
      `export function backoffMs(x: number, y: number): number { if (x <= 0) return y; return (y * x); }`,
      `// retry backoff\nexport function backoffMs(r: number, d: number): number { if (r <= 0) return d; return d * r; }`,
    ],
    semanticMutations: [
      `export function backoffMs(attempt: number, baseMs: number): number { if (attempt < 0) return baseMs; return baseMs * attempt; }`,
      `export function backoffMs(attempt: number, baseMs: number): number { if (attempt <= 0) return baseMs; return baseMs + attempt; }`,
      `export function backoffMs(attempt: number, baseMs: number): number { if (attempt <= 1) return baseMs; return baseMs * attempt; }`,
      `export function backoffMs(attempt: number, baseMs: number): number { return baseMs * attempt; }`,
      `export function backoffMs(attempt: number, baseMs: number): number { if (attempt <= 0) return 0; return baseMs * attempt; }`,
    ],
  },
  {
    domain: "cache",
    base: `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = nowMs - storedMs; return age <= ttlMs; }`,
    benignRefactors: [
      `export function isFresh(t: number, s: number, lim: number): boolean { const delta = t - s; return delta <= lim; }`,
      `function diff(a: number, b: number): number { return a - b; }\nexport function isFresh(n: number, m: number, k: number): boolean { const elapsed = diff(n, m); return elapsed <= k; }`,
      `function lte(a: number, b: number): boolean { return a <= b; }\nexport function isFresh(x: number, y: number, z: number): boolean { const d = x - y; return lte(d, z); }`,
      `export function isFresh(a: number, b: number, c: number): boolean { /* ttl check */ const e = (a - b); return e <= c; }`,
      `export function isFresh(now: number, prev: number, windowMs: number): boolean { const span = now - prev; return (span <= windowMs); }`,
    ],
    semanticMutations: [
      `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = nowMs - storedMs; return age < ttlMs; }`,
      `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = storedMs - nowMs; return age <= ttlMs; }`,
      `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = nowMs + storedMs; return age <= ttlMs; }`,
      `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = nowMs - storedMs; return age >= ttlMs; }`,
      `export function isFresh(nowMs: number, storedMs: number, ttlMs: number): boolean { const age = nowMs - storedMs; return age <= 60000; }`,
    ],
  },
  {
    domain: "rate-limiter",
    base: `export function allowReq(tokens: number, cost: number): boolean { if (cost <= 0) return false; return tokens >= cost; }`,
    benignRefactors: [
      `export function allowReq(avail: number, weight: number): boolean { if (weight <= 0) return false; return avail >= weight; }`,
      `function invalidCost(c: number): boolean { return c <= 0; }\nexport function allowReq(t: number, c: number): boolean { if (invalidCost(c)) return false; return t >= c; }`,
      `function enough(a: number, b: number): boolean { return a >= b; }\nexport function allowReq(x: number, y: number): boolean { if (y <= 0) return false; return enough(x, y); }`,
      `// token bucket\nexport function allowReq(t: number, w: number): boolean { if ((w <= 0)) return false; return (t >= w); }`,
      `export function allowReq(rem: number, req: number): boolean { if (req <= (0 as number)) return false; return rem >= req; }`,
    ],
    semanticMutations: [
      `export function allowReq(tokens: number, cost: number): boolean { if (cost < 0) return false; return tokens >= cost; }`,
      `export function allowReq(tokens: number, cost: number): boolean { if (cost <= 0) return true; return tokens >= cost; }`,
      `export function allowReq(tokens: number, cost: number): boolean { if (cost <= 0) return false; return tokens > cost; }`,
      `export function allowReq(tokens: number, cost: number): boolean { return tokens >= cost; }`,
      `export function allowReq(tokens: number, cost: number): boolean { if (cost <= 0) return false; return tokens <= cost; }`,
    ],
  },
];

describe("debruijn-ast 60-case multi-domain adversarial fuzzer (v13.0 Pillar 4)", () => {
  test("achieves 0/30 false positives on benign refactors & helper extractions across 6 domains", () => {
    let benignCount = 0;
    let falsePositives = 0;
    for (const fixture of MULTI_DOMAIN_CORPUS) {
      for (const refactor of fixture.benignRefactors) {
        benignCount += 1;
        const diff = compareDecisionSurfaceAst(fixture.base, refactor);
        if (!diff.alphaEquivalent || !diff.isBenignRefactor || diff.jaccardSimilarity !== 1) {
          falsePositives += 1;
        }
      }
    }
    expect(benignCount).toBe(30);
    expect(falsePositives).toBe(0);
  });

  test("achieves 30/30 (100% TPR) detection on semantic mutations across 6 domains", () => {
    let mutationCount = 0;
    let detected = 0;
    for (const fixture of MULTI_DOMAIN_CORPUS) {
      for (const mutant of fixture.semanticMutations) {
        mutationCount += 1;
        const diff = compareDecisionSurfaceAst(fixture.base, mutant);
        if (!diff.alphaEquivalent && !diff.isBenignRefactor) detected += 1;
      }
    }
    expect(mutationCount).toBe(30);
    expect(detected).toBe(30);
  });

  test("records inlined helper names and exact similarity 1.0 on renamed clones", () => {
    const first = MULTI_DOMAIN_CORPUS[0];
    const helperRefactor = first?.benignRefactors[2] ?? "";
    const res = canonicalizeTypeScriptAst(helperRefactor);
    expect(res.inlinedHelpers).toEqual(["expired"]);
    expect(computeAstSemanticSimilarity(first?.base ?? "", helperRefactor)).toBe(1);
  });

  test("invariant_probes detects empty catch, fail-open || true, unbounded while(true), and @ts-ignore", () => {
    const dirty = evaluateInvariantProbes([
      {
        path: "src/risky.ts",
        content: [
          "// @ts-ignore",
          "export function bad(ok: boolean) {",
          "  if (ok || true) {",
          "    try { throw new Error('x'); } catch {}",
          "  }",
          "  while (true) { const x = 1; }",
          "}",
        ].join("\n"),
      },
    ]);
    expect(dirty.passed).toBe(false);
    expect(dirty.findings.map((f) => f.probeId).sort()).toEqual([
      "no-empty-catch",
      "no-fail-open-or-true",
      "no-ts-ignore-bypass",
      "no-unbounded-while-true",
    ]);

    const clean = evaluateInvariantProbes([
      {
        path: "src/clean.ts",
        content: "export function ok(x: number): boolean { return x >= 0; }",
      },
    ]);
    expect(clean.passed).toBe(true);
    expect(clean.findings).toEqual([]);
  });
});
