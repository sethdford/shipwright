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

export interface ScenarioOutcome {
  readonly scenarioId: string;
  readonly met: boolean;
}

export interface IsolationCheck {
  readonly isolated: boolean;
  readonly leaks: readonly string[];
}

export interface PolicyEvaluability {
  readonly evaluable: boolean;
  readonly reasons: readonly string[];
}

export const PROTECTED_PATHS: readonly string[] = [
  ".github/workflows/",
  "tools/arch/",
  "evals/",
  "config/eval-manifest.json",
  ".github/CODEOWNERS",
];

const ALLOWLISTED_POLICY_FILES = [
  /^templates\/pipelines\/[^/]+\.json$/,
  /^config\/(models|defaults|policy)\.json$/,
];

const FORBIDDEN_SEGMENT =
  /^(command|argv|script|run|hook|entrypoint|exec|type|url|baseUrl|endpoint|urls)$/i;
const FORBIDDEN_POLICY_SUFFIX = /(?:_cmd|_url|_file|_dir|_path)$/i;

type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/**
 * Deterministic stratified sample across difficulty tiers (W2-14: e.g. 12 of 24 cases).
 * Allocates quotas proportional to tier size, filling any rounding remainder deterministically.
 */
export function stratifiedSample(
  cases: readonly HoldoutCase[],
  count: number,
  seed: number,
): HoldoutCase[] {
  if (count <= 0 || cases.length === 0) return [];
  if (count >= cases.length) return [...cases];
  const rng = mulberry32(seed);
  const buckets = new Map<HoldoutDifficulty, HoldoutCase[]>();
  for (const tier of HOLDOUT_TIERS) {
    const group = cases.filter((c) => c.tier === tier);
    if (group.length > 0) buckets.set(tier, shuffle(group, rng));
  }
  const picked: HoldoutCase[] = [];
  const leftovers: HoldoutCase[] = [];
  for (const [, group] of buckets) {
    const quota = Math.min(
      group.length,
      Math.max(1, Math.floor((group.length / cases.length) * count)),
    );
    picked.push(...group.slice(0, quota));
    leftovers.push(...group.slice(quota));
  }
  if (picked.length > count) return picked.slice(0, count);
  if (picked.length < count)
    picked.push(...shuffle(leftovers, rng).slice(0, count - picked.length));
  return picked;
}

/** Satisfaction fraction (W2-17): met scenarios / total scenarios, or null when none. */
export function scoreSatisfaction(outcomes: readonly ScenarioOutcome[]): number | null {
  if (outcomes.length === 0) return null;
  const met = outcomes.filter((o) => o.met).length;
  return met / outcomes.length;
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

/**
 * Proves holdout content never leaks into a build worktree or agent prompt (W2-23, #8639).
 * Flags any worktree path mentioning `holdout` or any holdout token appearing in the prompt.
 */
export function checkHoldoutIsolation(
  worktreeFiles: readonly string[],
  promptText: string,
  holdoutTokens: readonly string[],
): IsolationCheck {
  const leaks: string[] = [];
  for (const file of worktreeFiles) {
    if (/(^|\/)shipwright-holdout(\/|$)|holdout-scenarios/i.test(file)) {
      leaks.push(`worktree contains holdout path: ${file}`);
    }
  }
  for (const token of holdoutTokens) {
    if (token.length >= 8 && promptText.includes(token)) {
      leaks.push(`prompt contains holdout token: ${token.slice(0, 16)}...`);
    }
  }
  return { isolated: leaks.length === 0, leaks };
}

/**
 * Default-deny evaluability check for policy-changing PRs (W2-14).
 * Rejects executable code paths, protected paths, and non-allowlisted policy keys.
 */
export function checkPolicyEvaluable(
  changedFiles: readonly string[],
  changedKeys: readonly string[],
): PolicyEvaluability {
  const reasons: string[] = [];
  if (changedFiles.length === 0) reasons.push("no policy files changed");
  for (const file of changedFiles) {
    if (!ALLOWLISTED_POLICY_FILES.some((re) => re.test(file))) {
      reasons.push(`non-policy path modified: ${file}`);
    }
  }
  for (const key of changedKeys) {
    const segments = key.split(".");
    if (segments.some((s) => FORBIDDEN_SEGMENT.test(s) || FORBIDDEN_POLICY_SUFFIX.test(s))) {
      reasons.push(`executable or base-only field modified: ${key}`);
    }
  }
  return { evaluable: reasons.length === 0, reasons };
}
