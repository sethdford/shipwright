import { byCodeUnit } from "../../../shared/kernel/order";

/** The one hash that stands for every step of a run (a Merkle root), for the proof receipt (F1: no I/O). */

export interface TranscriptLeaf {
  readonly seq: number;
  readonly actor: string;
  readonly modelFamily: string;
  readonly tool: string;
  readonly target: string;
  readonly digest: string;
  readonly timestamp: string;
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
