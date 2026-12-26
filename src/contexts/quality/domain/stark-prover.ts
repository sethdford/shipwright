/**
 * Moonshot 3 (ADR-0073): Succinct STARK / FRI Execution Trace Prover & Verifier.
 *
 * Binds boundary states (`trace[0]`, `trace[steps-1]`) to `traceRoot`, commits folded FRI
 * evaluations to `friFoldRoot` with verified Merkle paths on every query, enforces exact
 * Merkle depths, bounds `steps <= 65536`, and binds full public inputs into Fiat-Shamir.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";
import {
  buildMerkleLayers,
  fpAdd,
  fpMod,
  fpMul,
  GOLDILOCKS_PRIME,
  hashLeaf,
  isValidSteps,
  MAX_STARK_STEPS,
  merklePath,
  parseCanonicalField,
  verifyMerklePath,
} from "./stark-merkle";

export { fpAdd, fpMod, fpMul, GOLDILOCKS_PRIME };

export interface StarkPublicInputs {
  readonly initState: string;
  readonly finalState: string;
  readonly coeffA: string;
  readonly coeffB: string;
  readonly steps: number;
}

export interface StarkQueryOpening {
  readonly index: number;
  readonly currentVal: string;
  readonly nextVal: string;
  readonly pairEvenVal: string;
  readonly pairOddVal: string;
  readonly foldedVal: string;
  readonly currentPath: readonly string[];
  readonly nextPath: readonly string[];
  readonly pairEvenPath: readonly string[];
  readonly pairOddPath: readonly string[];
  readonly foldedPath: readonly string[];
}

export interface StarkProof {
  readonly schema: "shipwright-stark-goldilocks-v1";
  readonly fieldPrime: string;
  readonly publicInputs: StarkPublicInputs;
  readonly traceRoot: string;
  readonly friFoldRoot: string;
  readonly initPath: readonly string[];
  readonly finalPath: readonly string[];
  readonly fiatShamirSeed: string;
  readonly openings: readonly StarkQueryOpening[];
}

export interface StarkVerifyResult {
  readonly verified: boolean;
  readonly queriesChecked: number;
  readonly violations: readonly string[];
}

const deriveChallengeIndices = (seed: string, steps: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => {
    const digest = sha256Hex(`${seed}|q|${i}`).slice(0, 12);
    return Number(BigInt(`0x${digest}`) % BigInt(steps - 1));
  });

const deriveFoldAlpha = (traceRoot: string, pub: StarkPublicInputs): bigint =>
  fpMod(BigInt(`0x${sha256Hex(JSON.stringify(["fri-alpha", traceRoot, pub])).slice(0, 16)}`)) || 7n;

const computeFsSeed = (
  traceRoot: string,
  friFoldRoot: string,
  pub: StarkPublicInputs,
  qCount: number,
): string => sha256Hex(JSON.stringify(["fs-v1", traceRoot, friFoldRoot, pub, qCount]));

function buildOpening(
  idx: number,
  trace: readonly bigint[],
  folded: readonly bigint[],
  traceLayers: readonly (readonly string[])[],
  friLayers: readonly (readonly string[])[],
): StarkQueryOpening {
  const pairIdx = Math.floor(idx / 2);
  const evenIdx = pairIdx * 2;
  return {
    index: idx,
    currentVal: (trace[idx] ?? 0n).toString(10),
    nextVal: (trace[idx + 1] ?? 0n).toString(10),
    pairEvenVal: (trace[evenIdx] ?? 0n).toString(10),
    pairOddVal: (trace[evenIdx + 1] ?? 0n).toString(10),
    foldedVal: (folded[pairIdx] ?? 0n).toString(10),
    currentPath: merklePath(traceLayers, idx),
    nextPath: merklePath(traceLayers, idx + 1),
    pairEvenPath: merklePath(traceLayers, evenIdx),
    pairOddPath: merklePath(traceLayers, evenIdx + 1),
    foldedPath: merklePath(friLayers, pairIdx),
  };
}

function buildExecutionTrace(
  initState: bigint,
  coeffA: bigint,
  coeffB: bigint,
  steps: number,
): { trace: bigint[]; publicInputs: StarkPublicInputs } {
  const trace: bigint[] = [fpMod(initState)];
  for (let i = 0; i < steps - 1; i++) trace.push(fpAdd(fpMul(coeffA, trace[i] ?? 0n), coeffB));
  const publicInputs: StarkPublicInputs = {
    initState: (trace[0] ?? 0n).toString(10),
    finalState: (trace[steps - 1] ?? 0n).toString(10),
    coeffA: fpMod(coeffA).toString(10),
    coeffB: fpMod(coeffB).toString(10),
    steps,
  };
  return { trace, publicInputs };
}

export function generateStarkTraceProof(
  initState: bigint,
  coeffA: bigint,
  coeffB: bigint,
  steps = 16,
  queryCount = 8,
): StarkProof {
  if (!isValidSteps(steps)) throw new Error(`steps must be power of 2 in [4, ${MAX_STARK_STEPS}]`);
  const { trace, publicInputs } = buildExecutionTrace(initState, coeffA, coeffB, steps);
  const traceLayers = buildMerkleLayers(trace.map((v, i) => hashLeaf(i, v)));
  const traceRoot = traceLayers[traceLayers.length - 1]?.[0] ?? "";
  const alpha = deriveFoldAlpha(traceRoot, publicInputs);
  const folded = Array.from({ length: steps / 2 }, (_, i) =>
    fpAdd(trace[2 * i] ?? 0n, fpMul(alpha, trace[2 * i + 1] ?? 0n)),
  );
  const friLayers = buildMerkleLayers(folded.map((v, i) => hashLeaf(i, v)));
  const friFoldRoot = friLayers[friLayers.length - 1]?.[0] ?? "";
  const fiatShamirSeed = computeFsSeed(traceRoot, friFoldRoot, publicInputs, queryCount);
  const openings = deriveChallengeIndices(fiatShamirSeed, steps, queryCount).map((idx) =>
    buildOpening(idx, trace, folded, traceLayers, friLayers),
  );
  return {
    schema: "shipwright-stark-goldilocks-v1",
    fieldPrime: GOLDILOCKS_PRIME.toString(10),
    publicInputs,
    traceRoot,
    friFoldRoot,
    initPath: merklePath(traceLayers, 0),
    finalPath: merklePath(traceLayers, steps - 1),
    fiatShamirSeed,
    openings,
  };
}

interface OpeningCtx {
  readonly coeffA: bigint;
  readonly coeffB: bigint;
  readonly alpha: bigint;
  readonly traceRoot: string;
  readonly friRoot: string;
  readonly depth: number;
}

function checkOpeningPaths(
  op: StarkQueryOpening,
  vals: readonly [bigint, bigint, bigint, bigint, bigint],
  pairIdx: number,
  q: number,
  ctx: OpeningCtx,
  out: string[],
): void {
  const [vCur, vNext, vEven, vOdd, vFold] = vals;
  const checks: ReadonlyArray<[string, number, readonly string[], number, string, string]> = [
    [hashLeaf(op.index, vCur), op.index, op.currentPath, ctx.depth, ctx.traceRoot, "current"],
    [hashLeaf(op.index + 1, vNext), op.index + 1, op.nextPath, ctx.depth, ctx.traceRoot, "next"],
    [
      hashLeaf(pairIdx * 2, vEven),
      pairIdx * 2,
      op.pairEvenPath,
      ctx.depth,
      ctx.traceRoot,
      "pairEven",
    ],
    [
      hashLeaf(pairIdx * 2 + 1, vOdd),
      pairIdx * 2 + 1,
      op.pairOddPath,
      ctx.depth,
      ctx.traceRoot,
      "pairOdd",
    ],
    [hashLeaf(pairIdx, vFold), pairIdx, op.foldedPath, ctx.depth - 1, ctx.friRoot, "friFold"],
  ];
  for (const [leaf, idx, path, d, root, name] of checks) {
    if (!verifyMerklePath(leaf, idx, path, d, root))
      out.push(`Query ${q}: ${name} Merkle path invalid`);
  }
}

function verifyStarkOpening(
  op: StarkQueryOpening | undefined,
  expectedIdx: number,
  q: number,
  ctx: OpeningCtx,
  violations: string[],
): void {
  if (!op || op.index !== expectedIdx) {
    violations.push(`Query ${q}: challenge index mismatch`);
    return;
  }
  const vCur = parseCanonicalField(op.currentVal);
  const vNext = parseCanonicalField(op.nextVal);
  const vEven = parseCanonicalField(op.pairEvenVal);
  const vOdd = parseCanonicalField(op.pairOddVal);
  const vFold = parseCanonicalField(op.foldedVal);
  if (vCur === null || vNext === null || vEven === null || vOdd === null || vFold === null) {
    violations.push(`Query ${q}: invalid field element`);
    return;
  }
  if (fpAdd(fpMul(ctx.coeffA, vCur), ctx.coeffB) !== vNext) {
    violations.push(`Query ${q}: AIR transition failed at ${op.index}`);
  }
  if (fpAdd(vEven, fpMul(ctx.alpha, vOdd)) !== vFold) {
    violations.push(`Query ${q}: FRI fold equation failed`);
  }
  checkOpeningPaths(
    op,
    [vCur, vNext, vEven, vOdd, vFold],
    Math.floor(op.index / 2),
    q,
    ctx,
    violations,
  );
}

function verifyHeaderAndBounds(proof: StarkProof, depth: number, violations: string[]) {
  const pub = proof.publicInputs;
  if (proof.schema !== "shipwright-stark-goldilocks-v1") violations.push("Invalid STARK schema");
  if (proof.fieldPrime !== GOLDILOCKS_PRIME.toString(10)) violations.push("Field prime mismatch");
  if (
    proof.fiatShamirSeed !==
    computeFsSeed(proof.traceRoot, proof.friFoldRoot, pub, proof.openings.length)
  ) {
    violations.push("Fiat-Shamir transcript mismatch");
  }
  if (proof.openings.length < 4) violations.push("Insufficient FRI query openings");
  const coeffA = parseCanonicalField(pub.coeffA);
  const coeffB = parseCanonicalField(pub.coeffB);
  const initV = parseCanonicalField(pub.initState);
  const finalV = parseCanonicalField(pub.finalState);
  if (coeffA === null || coeffB === null || initV === null || finalV === null) return null;
  if (!verifyMerklePath(hashLeaf(0, initV), 0, proof.initPath, depth, proof.traceRoot)) {
    violations.push("Boundary initState not bound to traceRoot");
  }
  if (
    !verifyMerklePath(
      hashLeaf(pub.steps - 1, finalV),
      pub.steps - 1,
      proof.finalPath,
      depth,
      proof.traceRoot,
    )
  ) {
    violations.push("Boundary finalState not bound to traceRoot");
  }
  return { coeffA, coeffB };
}

export function verifyStarkTraceProof(proof: StarkProof): StarkVerifyResult {
  const violations: string[] = [];
  const pub = proof.publicInputs;
  if (!isValidSteps(pub.steps)) {
    return { verified: false, queriesChecked: 0, violations: ["Invalid step count"] };
  }
  const depth = Math.round(Math.log2(pub.steps));
  const coeffs = verifyHeaderAndBounds(proof, depth, violations);
  if (!coeffs) {
    return {
      verified: false,
      queriesChecked: 0,
      violations: [...violations, "Invalid public field element"],
    };
  }
  const idxs = deriveChallengeIndices(proof.fiatShamirSeed, pub.steps, proof.openings.length);
  const ctx: OpeningCtx = {
    ...coeffs,
    alpha: deriveFoldAlpha(proof.traceRoot, pub),
    traceRoot: proof.traceRoot,
    friRoot: proof.friFoldRoot,
    depth,
  };
  for (let q = 0; q < proof.openings.length; q++) {
    verifyStarkOpening(proof.openings[q], idxs[q] ?? -1, q, ctx, violations);
  }
  return { verified: violations.length === 0, queriesChecked: proof.openings.length, violations };
}
