/** Reads the claims to commit to: from a bundle file, or the built-in sample for `zk demo`. */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { anyOf } from "../../../shared/kernel/text";
import type { ZkClaimEntry } from "../domain/zk-disclosure";

const DEMO_CLAIMS: readonly ZkClaimEntry[] = [
  { key: "soc2_controls_passed", value: "true" },
  { key: "iso27001_a825_passed", value: "true" },
  { key: "hipaa_164_312b_passed", value: "true" },
  { key: "reachable_high_cves", value: "0" },
  { key: "pii_leaks_detected", value: "0" },
  { key: "ledger_conservation_proved", value: "true" },
  { key: "proprietary_revenue_cents", value: "48920000_CONFIDENTIAL", confidential: true },
  { key: "internal_sbom_inventory", value: "secret-proprietary-sdk@4.2.1", confidential: true },
  { key: "customer_pii_table_ddl", value: "users_ssn_vault_private", confidential: true },
];

const SENSITIVE_KEY_RE = anyOf(
  [
    /secret/i,
    /private/i,
    /digest/i,
    /hash/i,
    /sha256/i,
    /merkle/i,
    /controls/i,
    /revenue/i,
    /ssn/i,
    /pii/i,
    /password/i,
    /token/i,
    /api[_-]?key/i,
    /email/i,
    /sbom/i,
    /credential/i,
    /salary/i,
    /vault/i,
    /ddl/i,
    /key/i,
  ],
  "i",
);

function extractClaimsFromBundle(
  parsed: unknown,
  discloseSet: ReadonlySet<string> | null,
): readonly ZkClaimEntry[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const obj = parsed as Record<string, unknown>;
  const claimsObj =
    obj.claims && typeof obj.claims === "object" && !Array.isArray(obj.claims)
      ? (obj.claims as Record<string, unknown>)
      : obj;
  const entries: ZkClaimEntry[] = [];
  for (const [k, v] of Object.entries(claimsObj)) {
    const val = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
    const confidential = discloseSet ? !discloseSet.has(k) : SENSITIVE_KEY_RE.test(k);
    entries.push({ key: k, value: val, confidential });
  }
  return entries;
}

export async function loadZkClaims(
  bundlePath: string | undefined,
  discloseSet: ReadonlySet<string> | null,
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly claims: readonly ZkClaimEntry[] }
  | { readonly ok: false; readonly err: string }
> {
  if (!bundlePath) return { ok: true, claims: DEMO_CLAIMS };
  const raw = await ws.readText(bundlePath).catch(() => null);
  if (!raw) return { ok: false, err: `zk prove [FAIL]: cannot read ${bundlePath}` };
  try {
    const claims = extractClaimsFromBundle(JSON.parse(raw), discloseSet);
    if (claims.length === 0) {
      return { ok: false, err: `zk prove [FAIL]: bundle ${bundlePath} contains no claims` };
    }
    return { ok: true, claims };
  } catch {
    return { ok: false, err: `zk prove [FAIL]: invalid JSON in ${bundlePath}` };
  }
}
