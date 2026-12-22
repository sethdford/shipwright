/**
 * Pure F1 FIPS 180-4 SHA-256 and 67-chain WOTS-SHA256-w16 helpers for Shipwright's
 * Federated Proof Mesh and Proof-Carrying A2A v1.0 handoffs.
 */

const K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function expandSchedule(buf: Uint8Array, off: number, w: Uint32Array): void {
  for (let i = 0; i < 16; i++) {
    const o = off + i * 4;
    w[i] =
      ((buf[o] ?? 0) << 24) |
      ((buf[o + 1] ?? 0) << 16) |
      ((buf[o + 2] ?? 0) << 8) |
      (buf[o + 3] ?? 0);
  }
  for (let i = 16; i < 64; i++) {
    const s0 = rotr(w[i - 15] ?? 0, 7) ^ rotr(w[i - 15] ?? 0, 18) ^ ((w[i - 15] ?? 0) >>> 3);
    const s1 = rotr(w[i - 2] ?? 0, 17) ^ rotr(w[i - 2] ?? 0, 19) ^ ((w[i - 2] ?? 0) >>> 10);
    w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
  }
}

function compressBlock(h: Uint32Array, w: Uint32Array): void {
  let [a, b, c, d, e, f, g, hh] = [
    h[0] ?? 0,
    h[1] ?? 0,
    h[2] ?? 0,
    h[3] ?? 0,
    h[4] ?? 0,
    h[5] ?? 0,
    h[6] ?? 0,
    h[7] ?? 0,
  ];
  for (let i = 0; i < 64; i++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const t1 = (hh + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    hh = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + s0 + maj) >>> 0;
  }
  const vals = [a, b, c, d, e, f, g, hh];
  for (let i = 0; i < 8; i++) h[i] = ((h[i] ?? 0) + (vals[i] ?? 0)) >>> 0;
}

export function meshSha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const padLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const bitHi = Math.floor((bytes.length * 8) / 0x1_0000_0000);
  const bitLo = (bytes.length * 8) >>> 0;
  new DataView(buf.buffer).setUint32(padLen - 8, bitHi, false);
  new DataView(buf.buffer).setUint32(padLen - 4, bitLo, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    expandSchedule(buf, off, w);
    compressBlock(h, w);
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, "0")).join("");
}

function wotsChain(start: string, steps: number, idx: number): string {
  let cur = start;
  for (let s = 0; s < steps; s++) cur = meshSha256Hex(`mesh-wots:${idx}:${cur}`);
  return cur;
}

function digestDigits(hex: string): readonly number[] {
  const out: number[] = [];
  let csum = 0;
  for (let i = 0; i < 64; i++) {
    const n = Number.parseInt(hex[i] ?? "0", 16);
    out.push(n);
    csum += 15 - n;
  }
  return [...out, (csum >>> 8) & 0xf, (csum >>> 4) & 0xf, csum & 0xf];
}

export function signMeshWots(digest: string, seed: string) {
  const digits = digestDigits(digest);
  const pub: string[] = [];
  const sig: string[] = [];
  for (let i = 0; i < 67; i++) {
    const sk = meshSha256Hex(`mesh-sk:${seed}:${i}`);
    pub.push(wotsChain(sk, 15, i));
    sig.push(wotsChain(sk, digits[i] ?? 0, i));
  }
  return {
    wotsPublicKeyHex: meshSha256Hex(pub.join(":")),
    wotsPublicKeyChains: pub,
    wotsSignatureChains: sig,
  };
}

export function verifyMeshWots(
  digest: string,
  pubHex: string,
  pub: readonly string[],
  sig: readonly string[],
): boolean {
  if (!Array.isArray(pub) || !Array.isArray(sig) || pub.length !== 67 || sig.length !== 67) {
    return false;
  }
  if (meshSha256Hex(pub.join(":")) !== pubHex) return false;
  const digits = digestDigits(digest);
  for (let i = 0; i < 67; i++) {
    if (wotsChain(sig[i] ?? "", 15 - (digits[i] ?? 0), i) !== pub[i]) return false;
  }
  return true;
}
