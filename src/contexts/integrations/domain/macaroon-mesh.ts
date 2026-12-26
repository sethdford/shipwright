/**
 * Moonshot 14 (ADR-0073): Cross-Org Federated Agent Mesh (A2A v1.0 + Attenuated Macaroon Tokens).
 *
 * Implements true RFC 2104 HMAC-SHA256 chained Macaroon capability tokens with JSON-framed
 * fields (zero delimiter collisions), fail-closed unknown-caveat rejection, strict numeric
 * validation on timestamps/budgets, and constant-time MAC comparison.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface CapabilityCaveat {
  readonly kind: "repo" | "action" | "expires_at_ms" | "max_budget_cents";
  readonly value: string;
}

export interface AttenuatedCapabilityToken {
  readonly schema: "federated-macaroon-v1";
  readonly issuerOrg: string;
  readonly subjectOrg: string;
  readonly tokenId: string;
  readonly caveats: readonly CapabilityCaveat[];
  readonly macHex: string;
}

export interface CapabilityRequest {
  readonly repo: string;
  readonly action: string;
  readonly nowMs: number;
  readonly requestedBudgetCents: number;
}

export interface CapabilityVerdict {
  readonly authorized: boolean;
  readonly issuerOrg: string;
  readonly subjectOrg: string;
  readonly caveatsChecked: number;
  readonly violations: readonly string[];
}

const enc = new TextEncoder();

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** True RFC 2104 HMAC-SHA256 over raw bytes (64-byte block key XOR 0x36 / 0x5c). */
function hmacSha256Hex(keyStr: string, msgStr: string): string {
  let keyBytes: Uint8Array = enc.encode(keyStr);
  if (keyBytes.length > 64) keyBytes = hexToBytes(sha256Hex(keyBytes));
  const block = new Uint8Array(64);
  block.set(keyBytes);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    ipad[i] = (block[i] ?? 0) ^ 0x36;
    opad[i] = (block[i] ?? 0) ^ 0x5c;
  }
  const inner = hexToBytes(sha256Hex(concatBytes(ipad, enc.encode(msgStr))));
  return sha256Hex(concatBytes(opad, inner));
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function initialMac(
  rootSecret: string,
  issuerOrg: string,
  subjectOrg: string,
  tokenId: string,
): string {
  return hmacSha256Hex(
    rootSecret,
    JSON.stringify(["macaroon-root-v1", issuerOrg, subjectOrg, tokenId]),
  );
}

function chainCaveatMac(prevMac: string, caveat: CapabilityCaveat): string {
  return hmacSha256Hex(prevMac, JSON.stringify(["caveat", caveat.kind, caveat.value]));
}

export function mintCapabilityToken(
  rootSecret: string,
  issuerOrg: string,
  subjectOrg: string,
  tokenId: string,
  initialCaveats: readonly CapabilityCaveat[] = [],
): AttenuatedCapabilityToken {
  if (!rootSecret) throw new Error("rootSecret cannot be empty");
  let mac = initialMac(rootSecret, issuerOrg, subjectOrg, tokenId);
  for (const c of initialCaveats) mac = chainCaveatMac(mac, c);
  return {
    schema: "federated-macaroon-v1",
    issuerOrg,
    subjectOrg,
    tokenId,
    caveats: [...initialCaveats],
    macHex: mac,
  };
}

export function attenuateCapabilityToken(
  token: AttenuatedCapabilityToken,
  caveat: CapabilityCaveat,
): AttenuatedCapabilityToken {
  return {
    ...token,
    caveats: [...token.caveats, caveat],
    macHex: chainCaveatMac(token.macHex, caveat),
  };
}

function checkCaveat(c: CapabilityCaveat, req: CapabilityRequest, violations: string[]): void {
  if (c.kind === "repo") {
    if (req.repo !== c.value)
      violations.push(`Repo "${req.repo}" denied by caveat repo=${c.value}`);
  } else if (c.kind === "action") {
    if (req.action !== c.value)
      violations.push(`Action "${req.action}" denied by caveat action=${c.value}`);
  } else if (c.kind === "expires_at_ms") {
    if (!/^\d+$/.test(c.value) || !Number.isFinite(req.nowMs) || req.nowMs > Number(c.value)) {
      violations.push(
        `Token expired or invalid timestamp (exp=${c.value}, now=${String(req.nowMs)})`,
      );
    }
  } else if (c.kind === "max_budget_cents") {
    if (
      !/^\d+$/.test(c.value) ||
      !Number.isFinite(req.requestedBudgetCents) ||
      req.requestedBudgetCents < 0 ||
      req.requestedBudgetCents > Number(c.value)
    ) {
      violations.push(
        `Budget ${String(req.requestedBudgetCents)}c rejected by caveat cap ${c.value}c`,
      );
    }
  } else {
    violations.push(
      `Unknown caveat kind rejected (fail-closed): ${String((c as { kind: unknown }).kind)}`,
    );
  }
}

export function verifyCapabilityToken(
  token: AttenuatedCapabilityToken,
  rootSecret: string,
  req: CapabilityRequest,
): CapabilityVerdict {
  const violations: string[] = [];
  if (!rootSecret) violations.push("rootSecret cannot be empty");
  if (token.schema !== "federated-macaroon-v1") violations.push("Invalid token schema");
  if (!token.issuerOrg || !token.subjectOrg || !token.tokenId) {
    violations.push("Missing issuerOrg, subjectOrg, or tokenId");
  }
  if (
    !Number.isFinite(req.nowMs) ||
    !Number.isFinite(req.requestedBudgetCents) ||
    req.requestedBudgetCents < 0
  ) {
    violations.push("Invalid request nowMs or requestedBudgetCents");
  }
  let expectedMac = initialMac(rootSecret, token.issuerOrg, token.subjectOrg, token.tokenId);
  for (const c of token.caveats) {
    expectedMac = chainCaveatMac(expectedMac, c);
    checkCaveat(c, req, violations);
  }
  if (!constantTimeEq(expectedMac, token.macHex)) {
    violations.push("MAC chain verification failed (token tampered or wrong root secret)");
  }
  return {
    authorized: violations.length === 0,
    issuerOrg: token.issuerOrg,
    subjectOrg: token.subjectOrg,
    caveatsChecked: token.caveats.length,
    violations,
  };
}
