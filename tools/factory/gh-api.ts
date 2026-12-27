import type { ProcessResult } from "../../src/shared/kernel/ports";
import type { GithubTwin, TwinCheckRun } from "../../src/testing/github-twin";
import { failProc, flagValue, okProc } from "../../src/testing/github-twin/gh-runner-api";
import type { FakeGitRemote } from "./git-remote";

/** The questions to `gh api` that the in-process twin does not answer, in GitHub's own shapes. */

interface ApiCall {
  readonly twin: GithubTwin;
  readonly git: FakeGitRemote;
  readonly argv: readonly string[];
  /** What the groups of the route's pattern matched. */
  readonly found: readonly string[];
  readonly query: URLSearchParams;
}

const NOT_FOUND = "gh: Not Found (HTTP 404)";
const json = (value: unknown): ProcessResult => okProc(`${JSON.stringify(value)}\n`);

const checkRow = (repo: string, run: TwinCheckRun) => ({
  id: run.id,
  name: run.name,
  status: run.status,
  conclusion: run.conclusion,
  head_sha: run.headSha,
  html_url: `https://github.com/${repo}/runs/${run.id}`,
  app: { slug: run.app },
});

function checkRuns({ twin, git, argv, found: [ref = ""] }: ApiCall): ProcessResult | null {
  const jq = flagValue(argv, "--jq");
  if (jq && jq !== ".check_runs") return null;
  const sha = ref === "HEAD" ? (git.head("main") ?? "") : ref;
  const rows = twin.store.listCheckRuns(sha).map((run) => checkRow(twin.store.repo, run));
  if (jq) return json(rows);
  return argv.includes("--silent")
    ? okProc("")
    : json({ total_count: rows.length, check_runs: rows });
}

function commits({ git, query }: ApiCall): ProcessResult {
  const rows = git.log("main", query.get("path") ?? undefined);
  return json(
    rows.map(({ sha, at, name, subject }) => ({
      sha,
      commit: { message: subject, author: { name, date: at } },
    })),
  );
}

function contributors({ git }: ApiCall): ProcessResult {
  const counts = new Map<string, number>();
  for (const { name } of git.log("main")) counts.set(name, (counts.get(name) ?? 0) + 1);
  return json([...counts].map(([login, contributions]) => ({ login, contributions })));
}

function contents({ git, found: [path = ""] }: ApiCall): ProcessResult {
  const text = git.read("main", path);
  return text === null ? failProc(NOT_FOUND) : json({ path, content: btoa(text) });
}

/** The words of the search, without its `is:` and `repo:` filters, must all be in the issue. */
function searchIssues({ twin, argv }: ApiCall): ProcessResult {
  const text = argv.find((a) => a.startsWith("q="))?.slice(2) ?? "";
  const words = text.toLowerCase().split(/\s+/);
  const wanted = words.filter((w) => !/^(is|repo|state|label):/.test(w));
  const found = twin.store
    .listIssues({ state: "all" })
    .filter((i) => wanted.every((w) => `${i.title} ${i.body}`.toLowerCase().includes(w)));
  const items = found.map(({ number, title, state, body }) => ({ number, title, state, body }));
  return json({ total_count: items.length, items });
}

function graphql({ git, argv }: ApiCall): ProcessResult {
  const path = argv.find((a) => a.startsWith("path="))?.slice(5);
  if (path === undefined) return failProc("fake GitHub: this GraphQL query has no answer here");
  const history = { totalCount: git.log("main", path).length };
  return json({ data: { repository: { defaultBranchRef: { target: { history } } } } });
}

/** What a failed check prints. */
export const CI_LOG = "error: a test file has to start with a comment that says what it tests";

/** A log has colours, and gh prints those only when it is asked to: without the flag a steward is blind. */
function jobLog({ argv }: ApiCall): ProcessResult {
  const flag = "--allow-escape-sequences";
  return argv.includes(flag)
    ? okProc(`\u001b[31m${CI_LOG}\u001b[0m\n`)
    : failProc(`the response contains terminal escape sequences; pass ${flag} to output it anyway`);
}

const none = () => json([]);
const REPO = "^repos/[^/]+/[^/]+/";
const ROUTES: readonly (readonly [RegExp, (call: ApiCall) => ProcessResult | null])[] = [
  [new RegExp(`${REPO}commits/([^/]+)/check-runs$`), checkRuns],
  [new RegExp(`${REPO}commits$`), commits],
  [new RegExp(`${REPO}contributors$`), contributors],
  [new RegExp(`${REPO}contents/(.+)$`), contents],
  [
    new RegExp(`${REPO}branches/main/protection$`),
    () => failProc("gh: Branch not protected (HTTP 404)"),
  ],
  [new RegExp(`${REPO}(?:code-scanning|dependabot)/alerts$`), none],
  [new RegExp(`${REPO}deployments$`), none],
  [new RegExp(`${REPO}actions/jobs/\\d+/logs$`), jobLog],
  [new RegExp(`${REPO}actions/workflows/ci.yml/runs$`), () => json({ workflow_runs: [] })],
  [/^user$/, () => json({ login: "tour", name: "Tour" })],
  [/^search\/issues$/, searchIssues],
  [/^graphql$/, graphql],
];

/** Answers a question, or null when the twin's own runner should: every write goes there. */
export function answerApi(
  twin: GithubTwin,
  git: FakeGitRemote,
  argv: readonly string[],
): ProcessResult | null {
  const method = flagValue(argv, "-X") ?? flagValue(argv, "--method") ?? "GET";
  if (method !== "GET") return null;
  const target = argv.find((a) => /^(repos\/|search\/|graphql$|user$)/.test(a)) ?? "";
  const [path = "", query = ""] = target.split("?");
  for (const [pattern, answer] of ROUTES) {
    const match = pattern.exec(path);
    if (match) {
      return answer({ twin, git, argv, found: match.slice(1), query: new URLSearchParams(query) });
    }
  }
  return null;
}
