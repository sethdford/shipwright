import type { ProcessRequest, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { failProc, flagValue, flagValues, handleApi, okProc } from "./gh-runner-api";
import { isApproved } from "./ports-convert";
import type { GithubTwinStore } from "./store";

const DEFAULT_BASE_SHA = "0".repeat(40);
const DEFAULT_HEAD_SHA = "f".repeat(40);

function issueView(store: GithubTwinStore, num: number): ProcessResult {
  const issue = store.getIssue(num);
  if (!issue) return failProc(`issue #${num} not found`);
  return okProc(
    JSON.stringify({
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state.toUpperCase(),
      author: { login: issue.author },
      labels: issue.labels.map((name) => ({ name })),
      milestone: null,
    }),
  );
}

function issueList(store: GithubTwinStore, argv: readonly string[]): ProcessResult {
  const state = (flagValue(argv, "--state") ?? "open") as "open" | "closed" | "all";
  const label = flagValue(argv, "--label");
  const limit = Number(flagValue(argv, "--limit") ?? "100");
  const items = store.listIssues({ state, label }).slice(0, limit);
  return okProc(
    JSON.stringify(
      items.map((i) => ({
        number: i.number,
        title: i.title,
        body: i.body,
        createdAt: i.createdAt,
        author: { login: i.author },
        labels: i.labels.map((name) => ({ name })),
        comments: i.comments.map((c) => ({ body: c.body, author: { login: c.author } })),
      })),
    ),
  );
}

function issueEdit(store: GithubTwinStore, argv: readonly string[]): ProcessResult {
  const num = Number(argv[3]);
  if (!store.getIssue(num)) return failProc(`issue #${num} not found`);
  for (const name of flagValues(argv, "--add-label")) store.addIssueLabel(num, name);
  for (const name of flagValues(argv, "--remove-label")) store.removeIssueLabel(num, name);
  return okProc("");
}

function issueCreate(
  store: GithubTwinStore,
  argv: readonly string[],
  stdin?: string,
): ProcessResult {
  const title = flagValue(argv, "--title") ?? "";
  const labels = flagValues(argv, "--label");
  for (const label of labels) {
    if (!store.hasLabel(label)) return failProc(`could not add label: '${label}' not found`);
  }
  const created = store.createIssue({ title, body: stdin ?? "", labels });
  return okProc(`https://github.com/${store.repo}/issues/${created.number}\n`);
}

function handleIssue(
  store: GithubTwinStore,
  argv: readonly string[],
  stdin?: string,
): ProcessResult {
  const sub = argv[2];
  if (sub === "view") return issueView(store, Number(argv[3]));
  if (sub === "list") return issueList(store, argv);
  if (sub === "create") return issueCreate(store, argv, stdin);
  if (sub === "edit") return issueEdit(store, argv);
  if (sub === "comment") {
    const num = Number(argv[3]);
    const c = store.commentOnIssue(num, { body: stdin ?? "" });
    return c
      ? okProc(`https://github.com/${store.repo}/issues/${num}#issuecomment-${c.id}\n`)
      : failProc(`issue #${num} not found`);
  }
  if (sub === "close") {
    const num = Number(argv[3]);
    const closed = store.closeIssue(num, flagValue(argv, "--comment"));
    return closed ? okProc("") : failProc(`issue #${num} not found`);
  }
  return failProc(`github-twin: unsupported gh issue subcommand: ${String(sub)}`);
}

function prList(store: GithubTwinStore, argv: readonly string[]): ProcessResult {
  const state = (flagValue(argv, "--state") ?? "open") as "open" | "closed" | "all";
  const limit = Number(flagValue(argv, "--limit") ?? "100");
  const draftOnly = argv.includes("--draft");
  const pulls = store
    .listPulls(state)
    .filter((p) => !draftOnly || p.draft)
    .slice(0, limit);
  return okProc(
    JSON.stringify(
      pulls.map((p) => ({
        number: p.number,
        title: p.title,
        body: p.body,
        headRefName: p.headRef,
        author: { login: p.author },
        labels: p.labels.map((name) => ({ name })),
        isDraft: p.draft,
        reviewDecision: isApproved(p) ? "APPROVED" : null,
        createdAt: p.createdAt,
        mergedAt: p.mergedAt,
        closedAt: p.closedAt,
        mergeCommit: p.mergeSha ? { oid: p.mergeSha } : null,
      })),
    ),
  );
}

function prCreate(store: GithubTwinStore, argv: readonly string[], stdin?: string): ProcessResult {
  const title = flagValue(argv, "--title") ?? "";
  const body = flagValue(argv, "--body") ?? stdin ?? "";
  const headRef = flagValue(argv, "--head") ?? "feat/unnamed";
  const labels = flagValues(argv, "--label");
  const draft = argv.includes("--draft");
  const headSha = store.getBranchHead(headRef) ?? DEFAULT_HEAD_SHA;
  const created = store.createPull({
    title,
    body,
    headRef,
    headSha,
    baseSha: DEFAULT_BASE_SHA,
    labels,
    draft,
  });
  return okProc(`https://github.com/${store.repo}/pull/${created.number}\n`);
}

function handlePr(store: GithubTwinStore, argv: readonly string[], stdin?: string): ProcessResult {
  const sub = argv[2];
  if (sub === "list") return prList(store, argv);
  if (sub === "create") return prCreate(store, argv, stdin);
  if (sub === "close") {
    const num = Number(argv[3]);
    const closed = store.closePull(num);
    return closed ? okProc("") : failProc(`PR #${num} not found`);
  }
  if (sub === "view") {
    const pull = store.getPull(Number(argv[3]));
    return pull
      ? okProc(JSON.stringify({ commits: pull.commits }))
      : failProc(`PR #${argv[3]} not found`);
  }
  return failProc(`github-twin: unsupported gh pr subcommand: ${String(sub)}`);
}

function dispatchGh(store: GithubTwinStore, req: ProcessRequest): ProcessResult {
  const [bin, group, sub] = req.argv;
  if (bin !== "gh") return failProc(`github-twin: unexpected executable: ${String(bin)}`);
  if (group === "auth" && sub === "status") {
    return okProc(`Logged in to github.com account ${store.login} (offline twin)\n`);
  }
  if (group === "issue") return handleIssue(store, req.argv, req.stdin);
  if (group === "pr") return handlePr(store, req.argv, req.stdin);
  if (group === "api") return handleApi(store, req.argv, req.stdin);
  if (group === "label" && sub === "create") {
    const name = req.argv[3] ?? "";
    if (!name) return failProc("github-twin: label name required");
    store.createLabel(name, flagValue(req.argv, "--color"), flagValue(req.argv, "--description"));
    return okProc("");
  }
  if (group === "run" && sub === "list") {
    const wf = flagValue(req.argv, "--workflow") ?? "shipwright-pipeline.yml";
    const limit = Number(flagValue(req.argv, "--limit") ?? "20");
    return okProc(JSON.stringify(store.listWorkflowRuns(wf, limit)));
  }
  return failProc(`github-twin: unsupported gh command: ${req.argv.join(" ")}`);
}

/**
 * In-process `ProcessRunner` backed by `GithubTwinStore`. Lets real `Gh*` adapters
 * (`GhGithubWriter`, `GhStewardReader`, `GhRunHistory`, etc.) run offline with zero network calls.
 */
export function createTwinGhRunner(store: GithubTwinStore): ProcessRunner {
  return {
    run: async (req) => dispatchGh(store, req),
  };
}
