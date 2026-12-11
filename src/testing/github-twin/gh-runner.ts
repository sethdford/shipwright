import type { ProcessRequest, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { failProc, flagValue, handleApi, okProc } from "./gh-runner-api";
import { isApproved } from "./ports-convert";
import type { GithubTwinStore } from "./store";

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
        author: { login: i.author },
        labels: i.labels.map((name) => ({ name })),
        comments: i.comments.map((c) => ({ body: c.body, author: { login: c.author } })),
      })),
    ),
  );
}

function handleIssue(
  store: GithubTwinStore,
  argv: readonly string[],
  stdin?: string,
): ProcessResult {
  const sub = argv[2];
  if (sub === "view") return issueView(store, Number(argv[3]));
  if (sub === "list") return issueList(store, argv);
  if (sub === "create") {
    const title = flagValue(argv, "--title") ?? "";
    const label = flagValue(argv, "--label");
    if (label && !store.hasLabel(label))
      return failProc(`could not add label: '${label}' not found`);
    const created = store.createIssue({ title, body: stdin ?? "", labels: label ? [label] : [] });
    return okProc(`https://github.com/${store.repo}/issues/${created.number}\n`);
  }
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

function handlePr(store: GithubTwinStore, argv: readonly string[]): ProcessResult {
  const sub = argv[2];
  if (sub === "list") {
    const state = (flagValue(argv, "--state") ?? "open") as "open" | "closed" | "all";
    const limit = Number(flagValue(argv, "--limit") ?? "100");
    const pulls = store.listPulls(state).slice(0, limit);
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
  if (group === "issue") return handleIssue(store, req.argv, req.stdin);
  if (group === "pr") return handlePr(store, req.argv);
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
