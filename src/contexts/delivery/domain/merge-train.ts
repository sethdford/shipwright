import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * Wave E5: Speculative Semantic Merge Train & Merkle Transcript Provenance.
 * Pure domain logic (F1) — detects file and semantic contract conflicts across
 * concurrent agent PRs, schedules graph-colored speculative merge waves, and
 * builds verifiable Merkle inclusion proofs over agent tool-call transcripts.
 */

export interface MergeCandidate {
  readonly prNumber: number;
  readonly branch: string;
  readonly title: string;
  readonly riskTier: 0 | 1 | 2;
  readonly touchedFiles: readonly string[];
  readonly exportedSymbols?: readonly string[];
  readonly checksPassed: boolean;
  readonly proofVerified: boolean;
}

export interface SemanticConflict {
  readonly prA: number;
  readonly prB: number;
  readonly kind: "file_overlap" | "shared_contract" | "context_coupling";
  readonly targets: readonly string[];
  readonly severity: "blocking" | "speculative_retest";
  readonly resolution: string;
}

export interface MergeTrainWave {
  readonly wave: number;
  readonly prs: readonly number[];
  readonly speculativeBranch: string;
  readonly parallelSafe: boolean;
}

export interface MergeTrainPlan {
  readonly schema: 1;
  readonly totalCandidates: number;
  readonly queued: readonly number[];
  readonly blocked: readonly { readonly prNumber: number; readonly reason: string }[];
  readonly conflicts: readonly SemanticConflict[];
  readonly waves: readonly MergeTrainWave[];
}

export interface TranscriptLeaf {
  readonly seq: number;
  readonly actor: string;
  readonly modelFamily: string;
  readonly tool: string;
  readonly target: string;
  readonly digest: string;
  readonly timestamp: string;
}

export interface MerkleStep {
  readonly position: "left" | "right";
  readonly hash: string;
}

export interface MerkleInclusionProof {
  readonly leafIndex: number;
  readonly leafHash: string;
  readonly siblings: readonly MerkleStep[];
  readonly root: string;
}

export interface TranscriptMerkleSummary {
  readonly root: string;
  readonly leafCount: number;
  readonly leafHashes: readonly string[];
  readonly modelFamilies: readonly string[];
}

function fnv32(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function domainDigest256(input: string): string {
  const seeds = [
    0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
  ];
  return seeds.map((s, idx) => fnv32(`${idx}:${input}`, s)).join("");
}

function contextPrefix(path: string): string | null {
  const m = /^src\/contexts\/([^/]+)\//.exec(path);
  return m?.[1] ?? null;
}

function mkConflict(
  a: MergeCandidate,
  b: MergeCandidate,
  kind: SemanticConflict["kind"],
  targets: readonly string[],
  severity: SemanticConflict["severity"],
  resolution: string,
): SemanticConflict {
  return { prA: a.prNumber, prB: b.prNumber, kind, targets, severity, resolution };
}

function intersect(a: readonly string[], b: readonly string[]): string[] {
  const setB = new Set(b);
  return a.filter((x) => setB.has(x));
}

function sharedContexts(a: MergeCandidate, b: MergeCandidate): string[] {
  const ctxA = new Set(a.touchedFiles.map(contextPrefix).filter((x): x is string => Boolean(x)));
  return [
    ...new Set(
      b.touchedFiles.map(contextPrefix).filter((x): x is string => Boolean(x && ctxA.has(x))),
    ),
  ];
}

function comparePair(a: MergeCandidate, b: MergeCandidate): SemanticConflict | null {
  const overlap = intersect(a.touchedFiles, b.touchedFiles);
  if (overlap.length > 0) {
    const msg = `Serialize PR #${b.prNumber} after PR #${a.prNumber} and auto-rebase`;
    return mkConflict(a, b, "file_overlap", overlap, "blocking", msg);
  }
  const sharedSyms = intersect(a.exportedSymbols ?? [], b.exportedSymbols ?? []);
  if (sharedSyms.length > 0) {
    const msg = `Re-verify shared contract symbols (${sharedSyms.join(", ")}) sequentially`;
    return mkConflict(a, b, "shared_contract", sharedSyms, "blocking", msg);
  }
  const ctx = sharedContexts(a, b);
  if (ctx.length === 0) return null;
  const msg = `Run speculative combined test matrix across context(s): ${ctx.join(", ")}`;
  return mkConflict(a, b, "context_coupling", ctx, "speculative_retest", msg);
}

export function detectSemanticConflicts(candidates: readonly MergeCandidate[]): SemanticConflict[] {
  const conflicts: SemanticConflict[] = [];
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i];
      const b = candidates[j];
      if (!a || !b) continue;
      const c = comparePair(a, b);
      if (c) conflicts.push(c);
    }
  }
  return conflicts;
}

function buildBlockingMap(conflicts: readonly SemanticConflict[]): Map<number, Set<number>> {
  const map = new Map<number, Set<number>>();
  for (const c of conflicts) {
    if (c.severity !== "blocking") continue;
    const sA = map.get(c.prA) ?? new Set<number>();
    sA.add(c.prB);
    map.set(c.prA, sA);
    const sB = map.get(c.prB) ?? new Set<number>();
    sB.add(c.prA);
    map.set(c.prB, sB);
  }
  return map;
}

function scheduleWaves(
  eligible: readonly MergeCandidate[],
  blocks: ReadonlyMap<number, ReadonlySet<number>>,
): MergeTrainWave[] {
  const waves: MergeTrainWave[] = [];
  const remaining = [...eligible];
  while (remaining.length > 0) {
    const wavePrs: number[] = [];
    for (let i = remaining.length - 1; i >= 0; i--) {
      const cand = remaining[i];
      if (!cand) continue;
      if (!wavePrs.some((p) => blocks.get(cand.prNumber)?.has(p))) {
        wavePrs.push(cand.prNumber);
        remaining.splice(i, 1);
      }
    }
    wavePrs.sort((a, b) => a - b);
    const idx = waves.length + 1;
    waves.push({
      wave: idx,
      prs: wavePrs,
      speculativeBranch: `merge-train/wave-${idx}-${wavePrs.join("-")}`,
      parallelSafe: true,
    });
  }
  return waves;
}

export function planSpeculativeTrain(candidates: readonly MergeCandidate[]): MergeTrainPlan {
  const blocked: { prNumber: number; reason: string }[] = [];
  const eligible: MergeCandidate[] = [];
  for (const c of candidates) {
    if (!c.checksPassed || !c.proofVerified) {
      blocked.push({
        prNumber: c.prNumber,
        reason: !c.checksPassed ? "CI checks not green" : "ProofReceipt not verified",
      });
    } else {
      eligible.push(c);
    }
  }
  eligible.sort((a, b) => a.riskTier - b.riskTier || a.prNumber - b.prNumber);
  const conflicts = detectSemanticConflicts(eligible);
  const waves = scheduleWaves(eligible, buildBlockingMap(conflicts));
  return {
    schema: 1,
    totalCandidates: candidates.length,
    queued: eligible.map((c) => c.prNumber),
    blocked,
    conflicts,
    waves,
  };
}

export function hashTranscriptLeaf(leaf: TranscriptLeaf): string {
  return domainDigest256(
    `leaf:${leaf.seq}|${leaf.actor}|${leaf.modelFamily}|${leaf.tool}|${leaf.target}|${leaf.digest}|${leaf.timestamp}`,
  );
}

function nextMerkleLevel(level: readonly string[]): string[] {
  const next: string[] = [];
  for (let i = 0; i < level.length; i += 2) {
    const left = level[i] ?? "";
    const right = level[i + 1] ?? left;
    next.push(domainDigest256(`node:${left}:${right}`));
  }
  return next;
}

export function buildTranscriptMerkleTree(
  leaves: readonly TranscriptLeaf[],
): TranscriptMerkleSummary {
  const leafHashes = leaves.map(hashTranscriptLeaf);
  const modelFamilies = [...new Set(leaves.map((l) => l.modelFamily))].sort(byCodeUnit);
  if (leafHashes.length === 0) {
    return { root: domainDigest256("empty"), leafCount: 0, leafHashes: [], modelFamilies };
  }
  let level = [...leafHashes];
  while (level.length > 1) level = nextMerkleLevel(level);
  return {
    root: level[0] ?? domainDigest256("empty"),
    leafCount: leaves.length,
    leafHashes,
    modelFamilies,
  };
}

export function proveTranscriptInclusion(
  leaves: readonly TranscriptLeaf[],
  leafIndex: number,
): MerkleInclusionProof | null {
  if (leafIndex < 0 || leafIndex >= leaves.length) return null;
  let level = leaves.map(hashTranscriptLeaf);
  const leafHash = level[leafIndex] ?? "";
  const siblings: MerkleStep[] = [];
  let idx = leafIndex;
  while (level.length > 1) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const siblingHash = level[siblingIdx] ?? level[idx] ?? "";
    siblings.push({ position: isRight ? "left" : "right", hash: siblingHash });
    level = nextMerkleLevel(level);
    idx = Math.floor(idx / 2);
  }
  return { leafIndex, leafHash, siblings, root: level[0] ?? leafHash };
}

export function verifyTranscriptInclusion(proof: MerkleInclusionProof): boolean {
  let acc = proof.leafHash;
  for (const step of proof.siblings) {
    acc =
      step.position === "left"
        ? domainDigest256(`node:${step.hash}:${acc}`)
        : domainDigest256(`node:${acc}:${step.hash}`);
  }
  return acc === proof.root;
}
