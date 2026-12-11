import type { ProcessResult } from "../../shared/kernel/ports";
import type { GithubTwinStore } from "./store";
import type { TwinComment, TwinInlineComment, TwinReview } from "./types";

export const okProc = (stdout: string): ProcessResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  timedOut: false,
});

export const failProc = (stderr: string, exitCode = 1): ProcessResult => ({
  exitCode,
  stdout: "",
  stderr,
  timedOut: false,
});

export function flagValue(argv: readonly string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i] ?? "";
    if (cur === name) return argv[i + 1];
    if (cur.startsWith(`${name}=`)) return cur.slice(name.length + 1);
  }
  return undefined;
}

export function flagValues(argv: readonly string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i] ?? "";
    if (cur === name && argv[i + 1] !== undefined) {
      out.push(argv[i + 1] as string);
      i++;
    } else if (cur.startsWith(`${name}=`)) {
      out.push(cur.slice(name.length + 1));
    }
  }
  return out;
}

const stripQuery = (path: string) => {
  const idx = path.indexOf("?");
  return idx === -1 ? path : path.slice(0, idx);
};

const jsonLines = (items: readonly unknown[]) =>
  items.map((x) => JSON.stringify(x)).join("\n") + (items.length > 0 ? "\n" : "");

function formatInlineRow(c: TwinInlineComment, jq: string | undefined) {
  if (!jq?.includes("replyTo")) return { login: c.author, body: c.body };
  return {
    id: c.id,
    login: c.author,
    type: c.isBot ? "Bot" : "User",
    association: c.association,
    body: c.body,
    at: c.createdAt,
    path: c.path,
    line: c.line,
    position: c.position,
    replyTo: c.inReplyTo,
    subject: c.subjectType,
  };
}

const formatReviewRow = (r: TwinReview) => ({
  id: r.id,
  login: r.author,
  type: r.isBot ? "Bot" : "User",
  association: r.association,
  body: r.body,
  at: r.submittedAt,
  state: r.state,
});

function formatConvRow(c: TwinComment, jq: string | undefined) {
  if (!jq?.includes("association")) return { login: c.author, body: c.body };
  return {
    id: c.id,
    login: c.author,
    type: c.isBot ? "Bot" : "User",
    association: c.association,
    body: c.body,
    at: c.createdAt,
  };
}

function getCommitChecks(store: GithubTwinStore, path: string): ProcessResult | null {
  const checksM = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path);
  if (checksM?.[1]) {
    return okProc(
      jsonLines(
        store.listCheckRuns(checksM[1]).map((r) => ({
          id: r.id,
          name: r.name,
          status: r.status,
          conclusion: r.conclusion,
          app: r.app,
        })),
      ),
    );
  }
  const statusM = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/status$/.exec(path);
  if (statusM?.[1]) {
    return okProc(
      jsonLines(
        store.listCommitStatuses(statusM[1]).map((s) => ({ context: s.context, state: s.state })),
      ),
    );
  }
  return null;
}

function getPullSubresource(
  store: GithubTwinStore,
  path: string,
  jq?: string,
): ProcessResult | null {
  const filesM = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/files$/.exec(path);
  if (filesM?.[1]) {
    const p = store.getPull(Number(filesM[1]));
    return p ? okProc(jsonLines(p.files)) : failProc(`HTTP 404: PR #${filesM[1]} not found`);
  }
  const inlineM = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/comments$/.exec(path);
  if (inlineM?.[1]) {
    const p = store.getPull(Number(inlineM[1]));
    return p
      ? okProc(jsonLines(p.inlineComments.map((c) => formatInlineRow(c, jq))))
      : failProc(`HTTP 404: PR #${inlineM[1]} not found`);
  }
  const revM = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/reviews$/.exec(path);
  if (revM?.[1]) {
    const p = store.getPull(Number(revM[1]));
    return p
      ? okProc(jsonLines(p.reviews.map(formatReviewRow)))
      : failProc(`HTTP 404: PR #${revM[1]} not found`);
  }
  const convM = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(path);
  if (convM?.[1]) {
    const num = Number(convM[1]);
    const comments = store.getPull(num)?.comments ?? store.getIssue(num)?.comments;
    return comments
      ? okProc(jsonLines(comments.map((c) => formatConvRow(c, jq))))
      : failProc(`HTTP 404: #${num} not found`);
  }
  return null;
}

function handleApiGet(store: GithubTwinStore, rawPath: string, jq?: string): ProcessResult {
  const path = stripQuery(rawPath);
  if (path === "user") return okProc(`${store.login}\n`);
  const perm = /^repos\/[^/]+\/[^/]+\/collaborators\/([^/]+)\/permission$/.exec(path);
  if (perm?.[1]) return okProc(`${store.getPermission(perm[1])}\n`);
  const pullM = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(path);
  if (pullM?.[1]) {
    const p = store.getPull(Number(pullM[1]));
    if (!p) return failProc(`HTTP 404: PR #${pullM[1]} not found`);
    return okProc(
      `${JSON.stringify({
        state: p.state === "open" ? "open" : "closed",
        merged: p.state === "merged",
        head: p.headSha,
        base: p.baseSha,
        ref: p.headRef,
        fork: p.crossRepository,
      })}\n`,
    );
  }
  const jobM = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(path);
  if (jobM?.[1]) {
    const run = store.getCheckRun(Number(jobM[1]));
    return run ? okProc(`${run.status}\n`) : failProc(`HTTP 404: job ${jobM[1]} not found`);
  }
  const logM = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(path);
  if (logM?.[1]) {
    const run = store.getCheckRun(Number(logM[1]));
    return run ? okProc(run.log) : failProc(`HTTP 404: job ${logM[1]} not found`);
  }
  return (
    getCommitChecks(store, path) ??
    getPullSubresource(store, path, jq) ??
    failProc(`github-twin: unsupported GET ${path}`)
  );
}

function handleApiPost(store: GithubTwinStore, rawPath: string, stdin?: string): ProcessResult {
  const path = stripQuery(rawPath);
  const replyM = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/comments\/(\d+)\/replies$/.exec(path);
  if (replyM?.[1] && replyM[2]) {
    const pr = Number(replyM[1]);
    const threadId = Number(replyM[2]);
    const payload = JSON.parse(stdin ?? "{}") as { body?: string };
    const root = store.getPull(pr)?.inlineComments.find((c) => c.id === threadId);
    const added = store.addInlineComment(pr, {
      body: payload.body ?? "",
      path: root?.path ?? "",
      line: root?.line ?? null,
      inReplyTo: threadId,
    });
    return added ? okProc(JSON.stringify({ id: added.id })) : failProc(`PR #${pr} not found`);
  }
  const commentM = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(path);
  if (commentM?.[1]) {
    const payload = JSON.parse(stdin ?? "{}") as { body?: string };
    const added = store.commentOnIssue(Number(commentM[1]), { body: payload.body ?? "" });
    return added ? okProc(JSON.stringify({ id: added.id })) : failProc(`#${commentM[1]} not found`);
  }
  const rerunM = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/rerun$/.exec(path);
  if (rerunM?.[1]) {
    const run = store.rerunJob(Number(rerunM[1]));
    return run ? okProc("{}") : failProc(`job ${rerunM[1]} not found`);
  }
  return failProc(`github-twin: unsupported POST ${path}`);
}

function extractApiPath(argv: readonly string[]): string | undefined {
  const withVal = new Set(["-X", "--method", "--jq", "--input", "-H"]);
  for (let i = 2; i < argv.length; i++) {
    const cur = argv[i] ?? "";
    if (withVal.has(cur)) {
      i++;
      continue;
    }
    if (cur.startsWith("-")) continue;
    return cur;
  }
  return undefined;
}

export function handleApi(
  store: GithubTwinStore,
  argv: readonly string[],
  stdin?: string,
): ProcessResult {
  const method = (flagValue(argv, "-X") ?? flagValue(argv, "--method") ?? "GET").toUpperCase();
  const jq = flagValue(argv, "--jq");
  const path = extractApiPath(argv);
  if (!path) return failProc("github-twin: missing gh api path");
  if (method === "GET") return handleApiGet(store, path, jq);
  if (method === "POST") return handleApiPost(store, path, stdin);
  return failProc(`github-twin: unsupported gh api method ${method} ${path}`);
}
