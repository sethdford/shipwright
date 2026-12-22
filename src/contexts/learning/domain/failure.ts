import type { AgentFailureKind } from "../../../shared/kernel/ports";
import { anyOf } from "../../../shared/kernel/text";
import { errorLines, lastErrorLine, normalizeFailureText } from "./failure-lines";
import { PIPELINE_VERDICT_RULE } from "./failure-verdicts";

// Failure classes (spec §6.2 error fingerprinting). Pure: F1 allows importing shared/kernel types.
export const FAILURE_CLASSES = [
  "auth",
  "invalid_input",
  "environment",
  "transient",
  "budget",
  "max_turns",
  "refusal",
  "schema",
  "truncated",
  "timeout",
  "execution",
  "contamination",
  "unknown",
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export interface FailureEvidence {
  /** The typed agent failure kind when the caller has one. It always wins over text. */
  readonly kind?: AgentFailureKind;
  /** Trusted HTTP status from an adapter/runner (outranks free log text, #8674). */
  readonly httpStatus?: number;
  /** Trusted API error code/type from an adapter/runner (outranks free log text, #8674). */
  readonly apiErrorCode?: string;
  /** Log or error text, for example the tail of a run log. */
  readonly text?: string;
  /** Strip OSC 8 hyperlinks, CR spinners, bracketed timestamps, and zero-width chars before matching. */
  readonly normalize?: boolean;
}

// Exhaustive over AgentFailureKind: a new kind fails the typecheck until it is mapped here.
const KIND_CLASS: Readonly<Record<AgentFailureKind, FailureClass>> = {
  auth: "auth",
  transient: "transient",
  budget: "budget",
  max_turns: "max_turns",
  refusal: "refusal",
  schema: "schema",
  truncated: "truncated",
  timeout: "timeout",
  execution: "execution",
  aborted: "execution",
};

interface Rule {
  readonly pattern: RegExp;
  readonly cls: FailureClass;
  /** "error" rules search error-like lines only; "any" rules search the whole text. */
  readonly scope: "any" | "error";
}

// The escalation lead-in (#8696, #8714): what may come before an anchored auth or invalid-input phrase.
// Real emitters (gh, git, Claude CLI, Shipwright logs) print at column 0; test runners & prose indent.
// Explicit and locale-independent, identical to bash (daemon-failure.sh, _DAEMON_LEAD) under LC_ALL=C and UTF-8.
const LEAD = String.raw`^(?:\d{4}[\-/]\d\d[\-/]\d\d[T ][\d:.]{1,20}(?:Z|[+\-]\d\d:?\d\d)? {1,2})?(?:\[\d[\dTZ:. +\-]{0,38}\] {1,2})?(?:\[(?:error|err|fatal)\] {1,2})?(?:(?:✗|✘|×|⚠|\uFE0F)(?: |\u00A0){0,2}){0,3}`;
// Up to two tool or annotation prefixes after the lead-in (`##[error]Error: ...`, `gh: error: ...`).
const PREFIX = String.raw`(?:(?:gh|error|fatal)[ :]{1,3}|##\[error\] ?|::error:: ?|claude code returned an error result: |fatal cli error: |cli exited \d{1,3} with minimal output: |pr creation failed: |pull request create failed: |(?:plan|design) stage produced api/cli error instead of an? (?:plan|design): ){0,2}`;
// What may end a prose-prone phrase: end of line or punctuation, never another word.
const END = String.raw`(?:[ \t]{0,3}$|[.:;!,])`;
// A host or repository name, and a URL, as explicit ASCII sets (no negated class: see LEAD).
const HOST = String.raw`[A-Za-z0-9.\-]{1,253}`;
const URL_CHARS = String.raw`[A-Za-z0-9:/._~%@+=?&#\-]`;
// The Anthropic API's authentication error body: JSON from the CLI and JS SDK, a Python repr from the Python SDK.
const Q = String.raw`\\?["']`;
const AUTH_BODY = String.raw`\{${Q}type${Q}: ?${Q}error${Q}, ?${Q}error${Q}: ?\{${Q}type${Q}: ?${Q}(?:authentication_error|permission_error)${Q}`;
const DAEMON_MSG = String.raw`[A-Za-z0-9 :/._"'?=&%@+\-]{0,255}`;
// Auth phrases, anchored after LEAD, optional column-0 Claude bullet, and PREFIX (#8696, #8714, #8722).
const AUTH_PHRASES = [
  String.raw`(?:claude code )?authentication failed(?:[ \t]{0,3}[.:;!,]?[ \t]{0,3}$| for '| for https?://| — check )`,
  `failed to authenticate${END}`,
  String.raw`api error: 401(?:[ \t:.,{]|$)`,
  String.raw`api error: 403 the security token included in the request is invalid\.?`,
  String.raw`api error: 403 \{${Q}error${Q}: ?\{${Q}code${Q}: ?403, ?${Q}message${Q}: ?${Q}[A-Za-z0-9 ._/'\-]{1,200}denied[A-Za-z0-9 ._/'\-]{0,200}${Q}, ?${Q}status${Q}: ?${Q}permission_denied${Q}\}\}`,
  String.raw`invalid api key(?:${END}|[ \t]{0,3}· (?:please run \/login|fix external api key)${END}| provided${END})`,
  `invalid x-api-key(?:${END}| token${END})`,
  String.raw`oauth token (?:is |has |has been )?(?:expired|invalid|revoked)(?:${END}|[ \t]{0,3}·)`,
  String.raw`not logged in(?:${END}|[ \t]{0,3}·| to (?:claude(?: api)?|github|anthropic|api)${END})`,
  "you are not logged into any github hosts",
  "to get started with github cli, please run: {1,2}gh auth login",
  `authentication required${END}`,
  String.raw`http 401: requires authentication|requires authentication \(http 401\)`,
  String.raw`(?:http 401: |error validating token: http 401: )?bad credentials(?:[ \t]{0,3}\((?:https?://|http 401\))|[ \t]{0,3}$)`,
  String.raw`(?:unhandled error: )?(?:requesterror \[httperror\]|httperror): (?:bad credentials|requires authentication)`,
  `request failed with status (?:code )?401(?:${END}| unauthorized${END})`,
  `401 unauthorized(?:${END}| - )`,
  `claude_code_oauth_token (?:is )?not set${END}`,
  "to use github cli in a github actions workflow, set the ",
  `could not read (?:username|password) for '${URL_CHARS}{1,200}': (?:terminal prompts disabled|no such device or address|device not configured)`,
  `unable to access '${URL_CHARS}{1,200}': the requested url returned error: 40[13]`,
  "remote: write access to repository not granted",
  String.raw`[A-Za-z0-9._\-]{1,64}@${HOST}: permission denied \(publickey`,
  String.raw`(?:remote: )?permission to [A-Za-z0-9._/\-]{1,200} denied to `,
  `npm (?:err!|error) (?:code e401|code eneedauth|401 unauthorized)`,
  String.raw`an unexpected error occurred: "https?://${URL_CHARS}{1,255}: request failed \\"401 unauthorized\\""`,
  String.raw`error response from daemon: ${DAEMON_MSG}(?:unauthorized(?:: (?:authentication required|incorrect username or password)|[ \t]{0,3}$)|denied: denied[ \t]{0,3}$)`,
  `failed to solve: failed to fetch anonymous token: ${DAEMON_MSG}40[13] (?:unauthorized|forbidden)`,
  String.raw`get https?://${URL_CHARS}{1,255} - 401[ \t]{0,3}$`,
  `(?:panic: )?post "https?://${URL_CHARS}{1,255}": 40[13] (?:unauthorized|forbidden)`,
  `(?:http 403: |graphql: )?resource not accessible by (?:integration|personal access token)`,
  "the token in [a-z_]{1,40} is invalid",
  'please run [`"]?claude login',
  AUTH_BODY,
].join("|");
// Structured forms that may be indented: bare API type after error prefix, gh auth status, pnpm 401, Error cause.
const AUTH_INDENTED = [
  String.raw`(?:error|fatal)[ :]{1,3}(?:401 )?authentication_error(?::|[ \t]{0,3}$)`,
  `x failed to log in to ${HOST} (?:account|using token)`,
  `x ${HOST}: authentication failed`,
  "- the token in [a-z_]{1,40} is invalid",
  String.raw`err_pnpm_fetch_401[ \t]{1,4}`,
  String.raw`\[cause\]: (?:authentication|permissiondenied)error: 40[13] ${AUTH_BODY}`,
].join("|");
// Structured 401/403 SDK/CLI responses after their emitter's token at the anchored lead-in (#8714).
const SDK_ERROR = String.raw`(?:uncaught (?:\(in promise\) )?)?(?:[a-z_]{1,30}\.){0,3}(?:authentication|permissiondenied)error: (?:error code: )?`;
const AUTH_RESPONSE = [
  `${LEAD}(?:(?:●|⏺) )?${PREFIX}(?:${SDK_ERROR}|api error: |error code: )?40[13](?: -)? ${AUTH_BODY}`,
  String.raw`${LEAD}(?:(?:●|⏺) )?${PREFIX}${SDK_ERROR}40[13] \{${Q}message${Q}: ?${Q}the security token included in the request is invalid\.?${Q}\}`,
  String.raw`^(?:\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3} - )?(?:error|critical|warning)(?::[a-z0-9_.]{1,40}:| - )error code: 40[13] - ${AUTH_BODY}`,
  String.raw`^\[(?:authentication|permissiondenied)error: 40[13] ${AUTH_BODY}`,
  String.raw`^[A-Za-z][A-Za-z0-9 _\-]{1,60}: (?:authentication|permissiondenied)error: 40[13] ${AUTH_BODY}`,
].join("|");
// gh lookup failures for an issue or PR number, anchored after LEAD and PREFIX.
const INVALID_PHRASES = [
  String.raw`graphql(?: error)?: could not resolve to an? (?:issue|pullrequest)(?:[ \t.,]|$)`,
  String.raw`http 404: not found \(https:\/\/api\.github\.com\/repos\/[A-Za-z0-9._\-]{1,100}\/[A-Za-z0-9._\-]{1,100}\/(?:issues|pulls)\/\d{1,10}\)`,
  String.raw`issue not found(?:[ \t]{0,5}$|:[ \t]{0,3}#?\d{1,10}[ \t]{0,5}$)`,
  String.raw`issue #?\d{1,10} does not exist${END}`,
].join("|");

// Every quantifier is bounded (`[^\n]{0,200}`, never `.*`): an unbounded `.*` on a long line
// backtracks super-linearly (ReDoS). A guard test in failure.test.ts enforces this.
const RULES: readonly Rule[] = [
  {
    pattern:
      /^(?:[ \t]|⚠|\uFE0F|✗|✘|×){0,4}Skipping integration tests: refusing to run inside a build-loop test gate[ \t]{0,20}$|^CONTAMINATION: (?:pipeline-state-missing|branch-switched)(?:[ \t]|$)/im,
    cls: "contamination",
    scope: "error",
  },
  {
    pattern: new RegExp(
      `${LEAD}(?:(?:●|⏺) )?${PREFIX}(?:${AUTH_PHRASES})|^[ \t]{0,8}(?:${AUTH_INDENTED})|${AUTH_RESPONSE}`,
      "im",
    ),
    cls: "auth",
    scope: "error",
  },
  {
    pattern: new RegExp(`${LEAD}${PREFIX}(?:${INVALID_PHRASES})`, "im"),
    cls: "invalid_input",
    scope: "error",
  },
  PIPELINE_VERDICT_RULE,
  {
    pattern: /sandbox is enabled but dependencies are missing/i,
    cls: "environment",
    scope: "any",
  },
  {
    pattern: anyOf(
      [
        /command not found/i,
        /enoent[^\n]{0,200}(node_modules|\.bin|tsconfig|package\.json)/i,
        /eacces[^\n]{0,200}(node_modules|\.bin|\.cache)/i,
        /error: lockfile/i,
        /lockfile is frozen/i,
        /could not (install|resolve) (dependencies|packages)/i,
      ],
      "i",
    ),
    cls: "environment",
    scope: "error",
  },
  {
    pattern: /\bcould not resolve host\b|\bENOTFOUND\b/i,
    cls: "environment",
    scope: "any",
  },
  {
    pattern: /\bLOOP BUDGET_EXHAUSTED\b|\bbudget_exhausted\b/i,
    cls: "budget",
    scope: "any",
  },
  {
    pattern: anyOf(
      [
        /\bHTTP(?:\/\d(?:\.\d)?)?\s+(?:429|5\d\d)\b/i,
        /\bstatus"?\s*:\s*"?(?:429|5\d\d)\b/i,
        /\b503 Service Unavailable\b/i,
        /\b502 Bad Gateway\b/i,
        /\bapi error: (?:429|5\d\d)\b/i,
        /\b(?:rate_limit_error|overloaded_error|api_error)\b/i,
        /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i,
        /\bretry-after\s*:/i,
      ],
      "i",
    ),
    cls: "transient",
    scope: "any",
  },
];

/** The rule patterns, exported so tests can check them (boundedness guard, parity corpus). */
export const RULE_PATTERNS: readonly RegExp[] = RULES.map((rule) => rule.pattern);

function stripQuotedProse(text: string): string {
  return text.replace(/"([^"\n]{1,160})"(\s*:)?|'([^'\n]{1,160})'(\s*:)?/g, (m, d, c1, s, c2) => {
    if (c1 || c2) return m;
    const inner = String(d ?? s ?? "").toLowerCase();
    if (
      inner === "rate_limit_error" ||
      inner === "overloaded_error" ||
      inner === "api_error" ||
      inner.startsWith("api error:")
    ) {
      return m;
    }
    return '""';
  });
}

function classifyTrustedSignal(evidence: FailureEvidence): FailureClass | null {
  if (evidence.kind !== undefined) return KIND_CLASS[evidence.kind];
  if (evidence.httpStatus === 401 || evidence.httpStatus === 403) return "auth";
  if (
    evidence.httpStatus === 429 ||
    (evidence.httpStatus !== undefined && evidence.httpStatus >= 500)
  ) {
    return "transient";
  }
  const code = (evidence.apiErrorCode ?? "").toLowerCase();
  if (code === "authentication_error" || code === "permission_error") return "auth";
  if (code === "rate_limit_error" || code === "overloaded_error" || code === "api_error") {
    return "transient";
  }
  return null;
}

export function classifyFailure(evidence: FailureEvidence): FailureClass {
  const trusted = classifyTrustedSignal(evidence);
  if (trusted !== null) return trusted;
  const raw = evidence.text ?? "";
  const text = evidence.normalize ? normalizeFailureText(raw) : raw;
  for (const rule of RULES) {
    const base = rule.scope === "error" ? errorLines(text) : text;
    const haystack = rule.cls === "transient" ? stripQuotedProse(base) : base;
    if (rule.pattern.test(haystack)) return rule.cls;
  }
  return "unknown";
}

/** FNV-1a, 32-bit: a pure, dependency-free hash for grouping identical failures. */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Groups identical failures: the normalised last error line, not the whole tail. */
export function failureFingerprint(cls: FailureClass, text: string): string {
  const normalised = lastErrorLine(text)
    .toLowerCase()
    .replace(/\/[^\s'":]+/g, "<path>")
    .replace(/\d{4}-\d{2}-\d{2}t?[\d:.z+-]*/g, "<time>")
    .replace(/0x[0-9a-f]+|\b[0-9a-f]{7,40}\b/g, "<hex>")
    .replace(/\d+/g, "0")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return `${cls}:${fnv1a(normalised)}`;
}
