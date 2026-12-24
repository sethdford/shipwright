/**
 * Holdout eval corpus schema, stratified sampling, satisfaction scoring, isolation checks,
 * and default-deny policy evaluability (W2-13, W2-14, W2-17, W2-23, #8638, #8639).
 * Pure domain (F1): no I/O, no external schema libraries.
 */

export const HOLDOUT_TIERS = ["trivial", "small", "medium", "large", "negative"] as const;
export type HoldoutDifficulty = (typeof HOLDOUT_TIERS)[number];

export const HOLDOUT_SPLITS = ["dev", "holdout"] as const;
export type HoldoutSplit = (typeof HOLDOUT_SPLITS)[number];

export interface HoldoutScenario {
  readonly id: string;
  readonly description: string;
  readonly mode: "executable" | "judged";
}

export interface HoldoutCase {
  readonly id: string;
  readonly issue: number | null;
  readonly problem: string;
  readonly baseSha: string;
  readonly tier: HoldoutDifficulty;
  readonly split: HoldoutSplit;
  readonly scenarios: readonly HoldoutScenario[];
  readonly oracleCommands: readonly (readonly string[])[];
}

export interface HoldoutManifest {
  readonly version: number;
  readonly repo: string;
  readonly commitSha: string;
  readonly cases: readonly HoldoutCase[];
}

const PROTECTED_PATHS: readonly string[] = [
  ".github/workflows/",
  "tools/arch/",
  "evals/",
  "config/eval-manifest.json",
  ".github/CODEOWNERS",
];

type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseScenario(raw: unknown, at: string): Parsed<HoldoutScenario> {
  if (!isObj(raw)) return { ok: false, reason: `${at}: scenario must be an object` };
  const { id, description, mode } = raw;
  if (typeof id !== "string" || !ID_RE.test(id))
    return { ok: false, reason: `${at}: invalid scenario id` };
  if (typeof description !== "string" || description.trim().length === 0)
    return { ok: false, reason: `${at}.${id}: description is required` };
  if (mode !== "executable" && mode !== "judged")
    return { ok: false, reason: `${at}.${id}: mode must be executable or judged` };
  return { ok: true, value: { id, description: description.trim(), mode } };
}

function isArgvList(raw: unknown): raw is readonly (readonly string[])[] {
  return (
    Array.isArray(raw) &&
    raw.every(
      (cmd) =>
        Array.isArray(cmd) &&
        cmd.length > 0 &&
        cmd.every((a) => typeof a === "string" && a.length > 0),
    )
  );
}

function parseScenarios(raw: unknown, id: string): Parsed<HoldoutScenario[]> {
  if (!Array.isArray(raw) || raw.length === 0)
    return { ok: false, reason: `case ${id}: scenarios must be non-empty` };
  const scenarios: HoldoutScenario[] = [];
  for (const [j, s] of raw.entries()) {
    const parsed = parseScenario(s, `case ${id}[${j}]`);
    if (!parsed.ok) return parsed;
    scenarios.push(parsed.value);
  }
  return { ok: true, value: scenarios };
}

function parseIssueNum(raw: unknown): number | null | -1 {
  if (raw === null || raw === undefined) return null;
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : -1;
}

function parseCase(raw: unknown, i: number): Parsed<HoldoutCase> {
  if (!isObj(raw)) return { ok: false, reason: `case ${i} must be an object` };
  const id = typeof raw.id === "string" && ID_RE.test(raw.id) ? raw.id : null;
  if (!id) return { ok: false, reason: `case ${i}: invalid id` };
  const issue = parseIssueNum(raw.issue);
  if (issue === -1) return { ok: false, reason: `case ${id}: invalid issue number` };
  if (typeof raw.problem !== "string" || raw.problem.trim().length === 0)
    return { ok: false, reason: `case ${id}: problem is required` };
  if (typeof raw.baseSha !== "string" || !SHA_RE.test(raw.baseSha))
    return { ok: false, reason: `case ${id}: baseSha must be a 40-hex sha` };
  if (!HOLDOUT_TIERS.includes(raw.tier as HoldoutDifficulty))
    return { ok: false, reason: `case ${id}: invalid tier` };
  if (!HOLDOUT_SPLITS.includes(raw.split as HoldoutSplit))
    return { ok: false, reason: `case ${id}: invalid split` };
  const scenarios = parseScenarios(raw.scenarios, id);
  if (!scenarios.ok) return scenarios;
  const cmds = raw.oracleCommands ?? [];
  if (!isArgvList(cmds)) return { ok: false, reason: `case ${id}: invalid oracleCommands` };
  return {
    ok: true,
    value: {
      id,
      issue,
      problem: raw.problem,
      baseSha: raw.baseSha,
      tier: raw.tier as HoldoutDifficulty,
      split: raw.split as HoldoutSplit,
      scenarios: scenarios.value,
      oracleCommands: cmds,
    },
  };
}

/** Fail-closed parser for a holdout corpus manifest. Rejects on any malformed or duplicate case. */
export function parseHoldoutManifest(raw: unknown): Parsed<HoldoutManifest> {
  if (!isObj(raw)) return { ok: false, reason: "manifest must be a JSON object" };
  if (raw.version !== 1) return { ok: false, reason: "manifest version must be 1" };
  if (typeof raw.repo !== "string" || !REPO_RE.test(raw.repo))
    return { ok: false, reason: "manifest repo must be owner/name" };
  if (typeof raw.commitSha !== "string" || !SHA_RE.test(raw.commitSha))
    return { ok: false, reason: "manifest commitSha must be a 40-hex sha" };
  if (!Array.isArray(raw.cases) || raw.cases.length === 0)
    return { ok: false, reason: "manifest cases must be a non-empty array" };
  const cases: HoldoutCase[] = [];
  const seen = new Set<string>();
  for (const [i, item] of raw.cases.entries()) {
    const c = parseCase(item, i);
    if (!c.ok) return c;
    if (seen.has(c.value.id)) return { ok: false, reason: `duplicate case id: ${c.value.id}` };
    seen.add(c.value.id);
    cases.push(c.value);
  }
  return {
    ok: true,
    value: { version: 1, repo: raw.repo, commitSha: raw.commitSha, cases },
  };
}

/** Returns any paths in `paths` that intersect Shipwright's protected paths (W2-13 veto). */
export function touchesProtectedPath(paths: readonly string[]): string[] {
  return paths.filter((p) => {
    const norm = p.replace(/^\.?\//, "");
    return PROTECTED_PATHS.some((prot) =>
      prot.endsWith("/") ? norm.startsWith(prot) : norm === prot,
    );
  });
}
