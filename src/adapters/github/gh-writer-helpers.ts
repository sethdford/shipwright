import { z } from "zod";
import type {
  CreatedPullRequest,
  CreatePullRequestInput,
  WriteOutcome,
} from "../../contexts/delivery";
import type {
  IncidentOutcome,
  IssueLabelUpdate,
  NewPatrolIssue,
} from "../../contexts/integrations";
import type {
  DurabilityError,
  FenceToken,
  IdempotencyKey,
  SideEffects,
} from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyGhError, runGhJson } from "./gh-json";

export const INCIDENT_LABEL = "shipwright:incident";
export const MAX_BODY_CHARS = 60_000;
export const MAX_TITLE_CHARS = 256;
export const OPEN_INCIDENT_LIMIT = 20;
export const STEWARD_REPO = "repos/{owner}/{repo}";
export const FULL_SHA = /^[0-9a-f]{40}$/;
export const BRANCH_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

export const idempotencyMarker = (key: IdempotencyKey): string =>
  `<!-- shipwright-idempotency-key: ${key} -->`;

const Author = z.object({ login: z.string() }).nullable().optional();
export const OpenIncident = z.object({
  number: z.number(),
  body: z.string().nullable(),
  author: Author,
  comments: z.array(z.object({ body: z.string(), author: Author })),
});
export type OpenIncident = z.infer<typeof OpenIncident>;

/** A marker counts only when written by the token's own login: anyone can paste a forged one. */
export const recorded = (incident: OpenIncident, marker: string, login: string): boolean =>
  (incident.author?.login === login && (incident.body ?? "").includes(marker)) ||
  incident.comments.some((c) => c.author?.login === login && c.body.includes(marker));

/** Trims the report body first so the marker, which is appended last, always survives. */
export const withMarker = (body: string, key: IdempotencyKey): string =>
  `${body.slice(0, MAX_BODY_CHARS)}\n\n${idempotencyMarker(key)}`;

export const labelMissing = (stderr: string): boolean =>
  /label.*not found|not found.*label|could not add label/i.test(stderr);

export const fenceError = (e: DurabilityError): AdapterError =>
  e.kind === "transient" || e.kind === "not_found"
    ? { kind: e.kind, message: e.message }
    : { kind: "failed", message: `${e.kind}: ${e.message}` };

export const parseIssueUrl = (stdout: string): Result<number, AdapterError> => {
  const match = /\/issues\/(\d+)$/.exec(stdout.trim())?.[1];
  return match
    ? ok(Number(match))
    : err({ kind: "failed", message: `no issue URL in gh output: ${stdout}` });
};

export const parsePrUrl = (stdout: string): string =>
  /https?:\/\/\S+/.exec(stdout.trim())?.[0] ?? stdout.trim();

export const cachedPr = (
  res: Readonly<Record<string, unknown>> | undefined,
): CreatedPullRequest => ({
  url: typeof res?.url === "string" ? res.url : "",
  action: "unchanged",
});

export const cachedIncident = (
  res: Readonly<Record<string, unknown>> | undefined,
): IncidentOutcome => ({
  issue: typeof res?.issue === "number" ? res.issue : 0,
  action: "unchanged",
});

export function labelFlags(labels: IssueLabelUpdate): string[] {
  const flags: string[] = [];
  for (const name of labels.add ?? []) if (name.trim()) flags.push("--add-label", name.trim());
  for (const name of labels.remove ?? []) {
    if (name.trim()) flags.push("--remove-label", name.trim());
  }
  return flags;
}

export const prCreateFlags = (input: CreatePullRequestInput, key?: IdempotencyKey): string[] => [
  "--title",
  input.title.slice(0, MAX_TITLE_CHARS),
  "--body",
  key ? withMarker(input.body, key) : input.body.slice(0, MAX_BODY_CHARS),
  "--base",
  input.base,
  "--head",
  input.head,
  ...input.labels.flatMap((l) => ["--label", l]),
  ...input.reviewers.flatMap((r) => ["--reviewer", r]),
];

/** Builds an env override preferring `SHIPWRIGHT_PUSH_TOKEN` so agent PRs trigger GitHub Actions CI. */
export function pushTokenEnv(
  env?: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> | undefined {
  const push = env?.SHIPWRIGHT_PUSH_TOKEN?.trim();
  if (!push || !env) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  out.GH_TOKEN = push;
  return out;
}

/** Reconciles an already-opened PR for `head` branch after a crash between `gh pr create` and `finish`. */
export async function findOpenPrUrl(
  runner: ProcessRunner,
  head: string,
  env?: Readonly<Record<string, string>>,
): Promise<string | null> {
  const r = await runOrFail(runner, {
    argv: [
      "gh",
      "pr",
      "list",
      "--head",
      head,
      "--state",
      "open",
      "--json",
      "url",
      "--jq",
      ".[0].url",
    ],
    ...(env ? { env } : {}),
    timeoutMs: 20_000,
  });
  const url = r.exitCode === 0 ? r.stdout.trim() : "";
  return /^https?:\/\//.test(url) ? url : null;
}

export async function isMerged(runner: ProcessRunner, pr: number): Promise<boolean> {
  const argv = ["gh", "pr", "view", String(pr), "--json", "state", "--jq", ".state"];
  const r = await runOrFail(runner, { argv, timeoutMs: 20_000 });
  return r.exitCode === 0 && r.stdout.trim() === "MERGED";
}

export const patrolIssueFlags = (input: NewPatrolIssue): string[] => [
  `--title=${input.title.slice(0, MAX_TITLE_CHARS)}`,
  "--body-file",
  "-",
  ...input.labels.flatMap((l) => (l.trim() ? ["--label", l.trim()] : [])),
];

export const incidentIssueFlags = (title: string): string[] => [
  `--title=${title.slice(0, MAX_TITLE_CHARS)}`,
  "--body-file",
  "-",
  "--label",
  INCIDENT_LABEL,
];

export const incidentLabelFlags = (): string[] => [
  INCIDENT_LABEL,
  "--color",
  "B60205",
  "--description",
  "Shipwright circuit-breaker incident",
];

export const cachedStdout = (res: Readonly<Record<string, unknown>> | undefined): string =>
  typeof res?.stdout === "string" ? res.stdout : "";

export const cachedProof = (
  res: Readonly<Record<string, unknown>> | undefined,
): { readonly commit: string; readonly baseUrl: string; readonly action: "unchanged" } => ({
  commit: typeof res?.commit === "string" ? res.commit : "",
  baseUrl: typeof res?.baseUrl === "string" ? res.baseUrl : "",
  action: "unchanged",
});

/** Reconcile-then-act under the fence: begins in `SideEffects`, acts if pending, then finishes. */
export async function runFencedWrite<T>(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  onDone: (result: Readonly<Record<string, unknown>> | undefined) => T,
  act: () => Promise<
    Result<{ readonly value: T; readonly record: Readonly<Record<string, unknown>> }, AdapterError>
  >,
): Promise<Result<T, AdapterError>> {
  if (!sideEffects) {
    return err({ kind: "failed", message: "F10: SideEffects ledger required for fenced writes" });
  }
  const begun = await sideEffects.begin(fence, key);
  if (!begun.ok) return err(fenceError(begun.error));
  if (begun.value.state === "done") return ok(onDone(begun.value.result));
  const outcome = await act();
  if (!outcome.ok) return outcome;
  const done = await sideEffects.finish(fence, key, outcome.value.record);
  return done.ok ? ok(outcome.value.value) : err(fenceError(done.error));
}

export function fencedOutcome(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  act: () => Promise<Result<WriteOutcome, AdapterError>>,
): Promise<Result<WriteOutcome, AdapterError>> {
  return runFencedWrite(
    sideEffects,
    fence,
    key,
    () => "unchanged" as const,
    async () => {
      const o = await act();
      return o.ok ? ok({ value: o.value, record: { outcome: o.value } }) : o;
    },
  );
}

export function fencedIncident(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  act: () => Promise<Result<IncidentOutcome, AdapterError>>,
): Promise<Result<IncidentOutcome, AdapterError>> {
  return runFencedWrite(sideEffects, fence, key, cachedIncident, async () => {
    const o = await act();
    return o.ok
      ? ok({ value: o.value, record: { issue: o.value.issue, action: o.value.action } })
      : o;
  });
}

export function fencedPr(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  act: () => Promise<Result<CreatedPullRequest, AdapterError>>,
): Promise<Result<CreatedPullRequest, AdapterError>> {
  return runFencedWrite(sideEffects, fence, key, cachedPr, async () => {
    const o = await act();
    return o.ok ? ok({ value: o.value, record: { url: o.value.url, action: o.value.action } }) : o;
  });
}

export const invalidPush = (msg: string): Promise<Result<WriteOutcome, AdapterError>> =>
  Promise.resolve(err({ kind: "failed", message: msg }));

export function fencedStdout(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  act: () => Promise<Result<string, AdapterError>>,
): Promise<Result<string, AdapterError>> {
  return runFencedWrite(sideEffects, fence, key, cachedStdout, async () => {
    const r = await act();
    return r.ok ? ok({ value: r.value, record: { stdout: r.value } }) : r;
  });
}

export async function fetchAuthenticatedLogin(
  runner: ProcessRunner,
): Promise<Result<string, AdapterError>> {
  const r = await runOrFail(runner, {
    argv: ["gh", "api", "user", "--jq", ".login"],
    timeoutMs: 30_000,
  });
  if (r.exitCode !== 0 || r.timedOut) return err(classifyGhError(r));
  const login = r.stdout.trim();
  return login ? ok(login) : err({ kind: "failed", message: "gh api user returned no login" });
}

/** Open incidents, lowest number first; the first one is the canonical incident. */
export async function fetchOpenIncidents(
  runner: ProcessRunner,
): Promise<Result<OpenIncident[], AdapterError>> {
  const found = await runGhJson(
    runner,
    [
      "gh",
      "issue",
      "list",
      "--state",
      "open",
      "--label",
      INCIDENT_LABEL,
      "--limit",
      String(OPEN_INCIDENT_LIMIT),
      "--json",
      "number,body,author,comments",
    ],
    z.array(OpenIncident),
  );
  return found.ok ? ok([...found.value].sort((a, b) => a.number - b.number)) : found;
}
