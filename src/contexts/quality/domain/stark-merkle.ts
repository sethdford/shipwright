/**
 * Moonshot 3 helper: Goldilocks field arithmetic and Merkle-tree proof primitives for STARK/FRI.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export const GOLDILOCKS_PRIME = 18446744069414584321n; // 2^64 - 2^32 + 1
export const MAX_STARK_STEPS = 65536;

export const fpMod = (x: bigint): bigint => {
  const r = x % GOLDILOCKS_PRIME;
  return r < 0n ? r + GOLDILOCKS_PRIME : r;
};
export const fpAdd = (a: bigint, b: bigint): bigint => fpMod(a + b);
export const fpMul = (a: bigint, b: bigint): bigint => fpMod(a * b);

export const hashLeaf = (idx: number, val: bigint): string =>
  sha256Hex(`stark-leaf|${idx}|${val.toString(10)}`);
export const hashNode = (left: string, right: string): string =>
  sha256Hex(`stark-node|${left}|${right}`);

export const isValidSteps = (n: number): boolean =>
  Number.isInteger(n) && n >= 4 && n <= MAX_STARK_STEPS && (n & (n - 1)) === 0;

export function parseCanonicalField(raw: string): bigint | null {
  if (!/^(0|[1-9]\d*)$/.test(raw)) return null;
  const v = BigInt(raw);
  return v >= 0n && v < GOLDILOCKS_PRIME ? v : null;
}

export function buildMerkleLayers(leaves: readonly string[]): string[][] {
  const layers: string[][] = [[...leaves]];
  let cur = layers[0] ?? [];
  while (cur.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(hashNode(cur[i] ?? "", cur[i + 1] ?? cur[i] ?? ""));
    }
    layers.push(next);
    cur = next;
  }
  return layers;
}

export function merklePath(layers: readonly (readonly string[])[], index: number): string[] {
  const path: string[] = [];
  let idx = index;
  for (let lvl = 0; lvl < layers.length - 1; lvl++) {
    const layer = layers[lvl] ?? [];
    path.push(layer[idx ^ 1] ?? layer[idx] ?? "");
    idx >>= 1;
  }
  return path;
}

export function verifyMerklePath(
  leaf: string,
  index: number,
  path: readonly string[],
  expectedDepth: number,
  root: string,
): boolean {
  if (path.length !== expectedDepth) return false;
  let acc = leaf;
  let idx = index;
  for (const sib of path) {
    acc = (idx & 1) === 0 ? hashNode(acc, sib) : hashNode(sib, acc);
    idx >>= 1;
  }
  return acc === root;
}
