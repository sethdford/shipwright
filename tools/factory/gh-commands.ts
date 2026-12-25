import type { ProcessResult } from "../../src/shared/kernel/ports";
import type { GithubTwin, TwinIssue, TwinPull } from "../../src/testing/github-twin";
import { failProc, flagValue, okProc } from "../../src/testing/github-twin/gh-runner-api";
import { answerApi } from "./gh-api";
import type { FakeGitRemote } from "./git-remote";

/** The `gh` commands a whole pipeline run needs that the in-process twin does not answer. */

const urlOf = ({ store }: GithubTwin): string => `https://github.com/${store.repo}`;

const flagValues = (argv: readonly string[], name: string): string[] =>
  argv.flatMap((arg, i) => (arg === name && argv[i + 1] !== undefined ? [argv[i + 1] ?? ""] : []));

/** `--json a,b` keeps only the named fields, and like `gh` refuses one it does not know. */
function pick(row: Readonly<Record<string, unknown>>, fields: readonly string[]) {
  const unknown = fields.find((f) => !(f in row));
  if (unknown) throw new Error(`Unknown JSON field: "${unknown}"`);
  return Object.fromEntries(fields.map((f) => [f, row[f]]));
}

export function applyJq(value: unknown, jq: string | undefined): ProcessResult {
  if (!jq) return okProc(JSON.stringify(value));
  const run = Bun.spawnSync(["jq", "-r", jq], { stdin: Buffer.from(JSON.stringify(value)) });
  return run.exitCode === 0 ? okProc(run.stdout.toString()) : failProc(run.stderr.toString());
}

const commentRows = (comments: TwinIssue["comments"]) =>
  comments.map((c) => ({ body: c.body, author: { login: c.author }, createdAt: c.createdAt }));

const issueRow = (twin: GithubTwin, i: TwinIssue) => ({
  number: i.number,
  title: i.title,
  body: i.body,
  state: i.state.toUpperCase(),
  stateReason: i.state === "closed" ? "COMPLETED" : "",
  createdAt: i.createdAt,
  closedAt: i.closedAt,
  url: `${urlOf(twin)}/issues/${i.number}`,
  author: { login: i.author },
  milestone: null,
  labels: i.labels.map((name) => ({ name })),
  comments: commentRows(i.comments),
});

const pullRow = (twin: GithubTwin, p: TwinPull) => ({
  number: p.number,
  title: p.title,
  body: p.body,
  state: p.state.toUpperCase(),
  url: `${urlOf(twin)}/pull/${p.number}`,
  headRefName: p.headRef,
  headRefOid: p.headSha,
  baseRefName: "main",
  isDraft: p.draft,
  author: { login: p.author },
  labels: p.labels.map((name) => ({ name })),
  reviewDecision: null,
  createdAt: p.createdAt,
  updatedAt: p.createdAt,
  mergeStateStatus: "CLEAN",
  comments: commentRows(p.comments),
  reviews: p.reviews.map((r) => ({ state: r.state, submittedAt: r.submittedAt })),
  statusCheckRollup: twin.store.listCheckRuns(p.headSha).map((r) => ({
    name: r.name,
    status: r.status.toUpperCase(),
    conclusion: r.conclusion?.toUpperCase() ?? "",
  })),
  mergedAt: p.mergedAt,
  closedAt: p.closedAt,
  mergeCommit: p.mergeSha ? { oid: p.mergeSha } : null,
  files: p.files.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions })),
  commits: p.commits,
});

function answerRows(
  argv: readonly string[],
  rows: readonly Readonly<Record<string, unknown>>[],
  one: boolean,
): ProcessResult {
  const fields = (flagValue(argv, "--json") ?? "").split(",").filter(Boolean);
  const picked = rows.map((r) => pick(r, fields));
  return applyJq(one ? picked[0] : picked, flagValue(argv, "--jq"));
}

type State = "open" | "closed" | "all";
const stateOf = (argv: readonly string[]) => (flagValue(argv, "--state") ?? "open") as State;
const limitOf = (argv: readonly string[]) => Number(flagValue(argv, "--limit") ?? "30");

/** Like `gh`: a label must exist, to be taken off too; adding and removing succeed or fail apart. */
function editIssue(twin: GithubTwin, argv: readonly string[]): ProcessResult {
  const num = Number(argv[3]);
  const { store } = twin;
  if (!store.getIssue(num)) return failProc(`issue #${num} not found`);
  const missing = (names: readonly string[]) => names.find((name) => !store.hasLabel(name));
  const add = flagValues(argv, "--add-label");
  const remove = flagValues(argv, "--remove-label");
  if (!missing(add)) for (const label of add) store.addIssueLabel(num, label);
  if (!missing(remove)) for (const label of remove) store.removeIssueLabel(num, label);
  const unknown = missing(add) ?? missing(remove);
  if (unknown === undefined) return okProc("");
  return failProc(`failed to update ${urlOf(twin)}/issues/${num}: '${unknown}' not found`);
}

function issueCommand(twin: GithubTwin, argv: readonly string[]): ProcessResult | null {
  if (argv[2] === "edit") return editIssue(twin, argv);
  if (argv[2] === "list") {
    const label = flagValue(argv, "--label");
    const found = twin.store.listIssues({ state: stateOf(argv), ...(label ? { label } : {}) });
    return answerRows(
      argv,
      found.slice(0, limitOf(argv)).map((i) => issueRow(twin, i)),
      false,
    );
  }
  if (argv[2] === "view") {
    const issue = twin.store.getIssue(Number(argv[3]));
    return issue
      ? answerRows(argv, [issueRow(twin, issue)], true)
      : failProc(`issue #${argv[3]} not found`);
  }
  return null;
}

function createPull(twin: GithubTwin, git: FakeGitRemote, argv: readonly string[]): ProcessResult {
  const headRef = flagValue(argv, "--head") ?? "";
  const headSha = git.head(headRef);
  const baseSha = git.head(flagValue(argv, "--base") ?? "main");
  if (!headSha || !baseSha) return failProc(`Head ref must be a branch: ${headRef}`);
  if (twin.store.listPulls("open").some((p) => p.headRef === headRef)) {
    return failProc(`a pull request for branch "${headRef}" already exists`);
  }
  const unknown = flagValues(argv, "--label").find((name) => !twin.store.hasLabel(name));
  if (unknown !== undefined) return failProc(`could not add label: '${unknown}' not found`);
  const pull = twin.store.createPull({
    title: flagValue(argv, "--title") ?? "",
    body: flagValue(argv, "--body") ?? "",
    labels: flagValues(argv, "--label"),
    headRef,
    headSha,
    baseSha,
    files: git.files(baseSha, headSha),
  });
  return okProc(`${urlOf(twin)}/pull/${pull.number}\n`);
}

const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)/gi;

function mergePull(twin: GithubTwin, git: FakeGitRemote, argv: readonly string[]): ProcessResult {
  const pull = twin.store.getPull(Number(argv[3]));
  if (pull?.state !== "open") return failProc(`PR #${argv[3]} is not open`);
  const pinned = flagValue(argv, "--match-head-commit");
  if (pinned && pinned !== git.head(pull.headRef)) return failProc("head commit has changed");
  const merged = git.squash("main", pull.headRef, `${pull.title} (#${pull.number})`);
  if (!merged) return failProc(`PR #${pull.number} is not mergeable`);
  if (argv.includes("--delete-branch")) git.deleteBranch(pull.headRef);
  twin.store.mergePull(pull.number, merged);
  for (const [, issue] of pull.body.matchAll(CLOSES)) twin.store.closeIssue(Number(issue));
  return okProc("");
}

function pullCommand(
  twin: GithubTwin,
  git: FakeGitRemote,
  argv: readonly string[],
): ProcessResult | null {
  const sub = argv[2];
  if (sub === "create") return createPull(twin, git, argv);
  if (sub === "merge") return mergePull(twin, git, argv);
  if (sub === "comment") {
    const body = flagValue(argv, "--body") ?? "";
    const done = twin.store.commentOnIssue(Number(argv[3]), { body });
    return done ? okProc("") : failProc(`PR #${argv[3]} not found`);
  }
  if (sub === "list") {
    const head = flagValue(argv, "--head");
    const rows = twin.store
      .listPulls(stateOf(argv))
      .filter((p) => (!head || p.headRef === head) && (!argv.includes("--draft") || p.draft))
      .slice(0, limitOf(argv));
    return answerRows(
      argv,
      rows.map((p) => pullRow(twin, p)),
      false,
    );
  }
  if (sub === "diff") {
    const pull = twin.store.getPull(Number(argv[3]));
    if (!pull) return failProc(`PR #${argv[3]} not found`);
    return okProc(git.diff(pull.baseSha, pull.headSha, argv.includes("--name-only")));
  }
  if (sub === "view") {
    const pull = twin.store.getPull(Number(argv[3]));
    return pull
      ? answerRows(argv, [pullRow(twin, pull)], true)
      : failProc(`PR #${argv[3]} not found`);
  }
  return null;
}

/** Answers `argv`, or null when the twin's own runner should. */
export function answerGh(
  twin: GithubTwin,
  git: FakeGitRemote,
  argv: readonly string[],
): ProcessResult | null {
  if (argv[1] === "auth" && argv[2] === "token") return okProc("fake-token\n");
  if (argv[1] === "auth") return okProc("Logged in to github.com\n");
  if (argv[1] === "repo") {
    return answerRows(argv, [{ nameWithOwner: twin.store.repo, url: urlOf(twin) }], true);
  }
  if (argv[1] === "api") return answerApi(twin, git, argv);
  if (argv[1] === "issue") return issueCommand(twin, argv);
  if (argv[1] === "pr") return pullCommand(twin, git, argv);
  return null;
}
