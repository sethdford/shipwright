// The only file allowed to run `gh` write subcommands (rule F10, tools/arch/rules/f10-*.yml).
// Every GitHub write (GithubWriter, StewardWriter, DaemonGithubWriter, DeliveryGithubWriter)
// requires a live FenceToken + IdempotencyKey validated against SideEffects before acting.
import type {
  CreatedPullRequest,
  CreatePullRequestInput,
  DeliveryGithubWriter,
  StewardWriter,
  WriteOutcome,
} from "../../contexts/delivery";
import type {
  DaemonGithubWriter,
  DaemonWriteOutcome,
  GithubWriter,
  IncidentOutcome,
  IncidentReport,
  IssueLabelUpdate,
  NewPatrolIssue,
} from "../../contexts/integrations";
import type { FenceToken, IdempotencyKey, SideEffects } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyGhError } from "./gh-json";
import { withLabels } from "./gh-missing-label";
import { ghGet, markedBy } from "./gh-steward-reader";
import * as g from "./gh-writer-git";
import * as h from "./gh-writer-helpers";
import { patiently, type Sleep } from "./patiently";

export const { INCIDENT_LABEL, idempotencyMarker, MAX_BODY_CHARS, MAX_TITLE_CHARS } = h;

type R<T> = Promise<Result<T, AdapterError>>;

export class GhGithubWriter
  implements GithubWriter, StewardWriter, DaemonGithubWriter, DeliveryGithubWriter
{
  private login: string | undefined;
  private readonly prEnv: h.Env | undefined;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly sideEffects: SideEffects,
    env?: Readonly<Record<string, string | undefined>>,
    private readonly sleep: Sleep = Bun.sleep,
  ) {
    this.prEnv = h.pushTokenEnv(env);
  }

  ensureIncident(fence: FenceToken, key: IdempotencyKey, report: IncidentReport) {
    return patiently(this.sleep, () =>
      h.fencedIncident(this.sideEffects, fence, key, () => this.reconcileIncident(key, report)),
    );
  }

  private async reconcileIncident(key: IdempotencyKey, report: IncidentReport): R<IncidentOutcome> {
    const me = await this.authenticatedLogin();
    if (!me.ok) return me;
    const found = await h.fetchOpenIncidents(this.runner);
    if (!found.ok) return found;
    const already = found.value.find((i) => h.recorded(i, h.idempotencyMarker(key), me.value));
    if (already) return ok({ issue: already.number, action: "unchanged" });
    const body = h.withMarker(report.body, key);
    const [canonical] = found.value;
    if (!canonical) return this.createIncident(me.value, key, report.title, body);
    const r = await this.gh(
      ["issue", "comment", String(canonical.number), "--body-file", "-"],
      body,
    );
    return r.ok ? ok({ issue: canonical.number, action: "commented" }) : r;
  }

  replyToReviewComment(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    threadId: number,
    body: string,
  ) {
    const list = `${h.STEWARD_REPO}/pulls/${pr}/comments`;
    return patiently(this.sleep, () =>
      h.fencedOutcome(this.sideEffects, fence, key, () =>
        this.postOnce(key, list, `${list}/${threadId}/replies`, body),
      ),
    );
  }

  commentOnPull(fence: FenceToken, key: IdempotencyKey, pr: number, body: string) {
    const path = `${h.STEWARD_REPO}/issues/${pr}/comments`;
    return patiently(this.sleep, () =>
      h.fencedOutcome(this.sideEffects, fence, key, () => this.postOnce(key, path, path, body)),
    );
  }

  rerunJob(fence: FenceToken, key: IdempotencyKey, jobId: number) {
    return h.fencedOutcome(this.sideEffects, fence, key, async () => {
      const status = await ghGet(this.runner, `${h.STEWARD_REPO}/actions/jobs/${jobId}`, ".status");
      if (!status.ok) return status;
      if (status.value.trim() !== "completed") return ok("unchanged");
      const url = `${h.STEWARD_REPO}/actions/jobs/${jobId}/rerun`;
      const r = await this.gh(["api", "-X", "POST", url]);
      return r.ok ? ok("done") : r;
    });
  }

  pushCommit(fence: FenceToken, key: IdempotencyKey, repoDir: string, branch: string, sha: string) {
    if (!h.FULL_SHA.test(sha) || !h.BRANCH_NAME.test(branch))
      return h.invalidPush(`refusing push of ${sha} to ${branch}`);
    return patiently(this.sleep, () =>
      h.fencedOutcome(this.sideEffects, fence, key, () =>
        g.gitPushRef(this.runner, repoDir, branch, sha),
      ),
    );
  }

  pushBranch(fence: FenceToken, key: IdempotencyKey, repoDir: string, branch: string) {
    if (!h.BRANCH_NAME.test(branch))
      return h.invalidPush(`refusing push to invalid branch ${branch}`);
    return patiently(this.sleep, () =>
      h.fencedOutcome(this.sideEffects, fence, key, () =>
        g.gitPushHead(this.runner, repoDir, branch),
      ),
    );
  }

  createPullRequest(fence: FenceToken, key: IdempotencyKey, input: CreatePullRequestInput) {
    const open = async (): R<CreatedPullRequest> => {
      const existing = await h.findOpenPrUrl(this.runner, input.head, this.prEnv);
      if (existing) return ok({ url: existing, action: "unchanged" });
      const args = ["pr", "create", ...h.prCreateFlags(input, key)];
      const created = await this.ghLabelled(args, undefined, this.prEnv);
      return created.ok ? ok({ url: h.parsePrUrl(created.value), action: "done" }) : created;
    };
    return patiently(this.sleep, () => h.fencedPr(this.sideEffects, fence, key, open));
  }

  updateIssueLabels(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    labels: IssueLabelUpdate,
  ) {
    const argv = ["issue", "edit", String(issue), ...h.labelFlags(labels)];
    if (argv.length === 3) return Promise.resolve(ok("unchanged" as const));
    return patiently(this.sleep, () => this.fencedGh(fence, key, argv));
  }

  editIssueLabels(fence: FenceToken, key: IdempotencyKey, issue: number, add: readonly string[]) {
    const argv = ["issue", "edit", String(issue), ...h.labelFlags({ add })];
    if (argv.length === 3) return Promise.resolve(ok("unchanged" as const));
    return patiently(this.sleep, () => this.fencedGh(fence, key, argv));
  }

  /** Creates the label, or gives an existing one this text. */
  ensureLabel(fence: FenceToken, key: IdempotencyKey, name: string, text: string) {
    return this.fencedGh(fence, key, ["label", "create", name, "--force", "--description", text]);
  }

  commentOnIssue(fence: FenceToken, key: IdempotencyKey, issue: number, body: string) {
    const args = ["issue", "comment", String(issue), "--body-file", "-"];
    return this.fencedGh(fence, key, args, h.withMarker(body, key));
  }

  closeIssue(fence: FenceToken, key: IdempotencyKey, issue: number, comment?: string) {
    if (!comment)
      return patiently(this.sleep, () =>
        this.fencedGh(fence, key, ["issue", "close", String(issue)]),
      );
    return this.fencedGh(fence, key, ["issue", "close", String(issue), "--comment", comment]);
  }

  closePullRequest(fence: FenceToken, key: IdempotencyKey, pr: number, deleteBranch: boolean) {
    const extra = deleteBranch ? ["--delete-branch"] : [];
    return this.fencedGh(fence, key, ["pr", "close", String(pr), ...extra]);
  }

  commentOnPr(fence: FenceToken, key: IdempotencyKey, pr: number, body: string) {
    const args = ["pr", "comment", String(pr), "--body-file", "-"];
    return this.fencedGh(fence, key, args, h.withMarker(body, key));
  }

  /** Merges as the push identity (SHIPWRIGHT_PUSH_TOKEN) when set, so the push to base starts CI. */
  mergePullRequestSquash(fence: FenceToken, key: IdempotencyKey, pr: number, headSha?: string) {
    const pin = headSha ? ["--match-head-commit", headSha] : [];
    const args = ["pr", "merge", String(pr), "--squash", "--delete-branch", ...pin];
    return patiently(this.sleep, (attempt) =>
      h.fencedOutcome(this.sideEffects, fence, key, async () => {
        // The answer of the first attempt can be lost after GitHub merged.
        if (attempt > 0 && (await h.isMerged(this.runner, pr))) return ok("done" as const);
        const r = await this.gh(args, undefined, 60_000, this.prEnv);
        return r.ok ? ok("done" as const) : r;
      }),
    );
  }

  createPatrolIssue(fence: FenceToken, key: IdempotencyKey, input: NewPatrolIssue) {
    return h.fencedIncident(this.sideEffects, fence, key, async () => {
      const created = await this.ghLabelled(
        ["issue", "create", ...h.patrolIssueFlags(input)],
        h.withMarker(input.body, key),
      );
      if (!created.ok) return created;
      const parsed = h.parseIssueUrl(created.value);
      return ok({ issue: parsed.ok ? parsed.value : 0, action: "created" });
    });
  }

  runFencedGh(
    fence: FenceToken,
    key: IdempotencyKey,
    args: readonly string[],
    stdin?: string,
    timeoutMs = 30_000,
  ) {
    return h.fencedStdout(this.sideEffects, fence, key, () => this.gh(args, stdin, timeoutMs));
  }

  private fencedGh(
    fence: FenceToken,
    key: IdempotencyKey,
    args: readonly string[],
    stdin?: string,
  ): R<DaemonWriteOutcome> {
    return h.fencedOutcome(this.sideEffects, fence, key, async () => {
      const r = await this.ghLabelled(args, stdin);
      return r.ok ? ok("done") : r;
    });
  }

  private async postOnce(
    key: IdempotencyKey,
    listPath: string,
    postPath: string,
    body: string,
  ): R<WriteOutcome> {
    const me = await this.authenticatedLogin();
    if (!me.ok) return me;
    const seen = await markedBy(this.runner, listPath, me.value, h.idempotencyMarker(key));
    if (!seen.ok) return seen;
    if (seen.value) return ok("unchanged");
    const payload = JSON.stringify({ body: h.withMarker(body, key) });
    const r = await this.gh(["api", "-X", "POST", postPath, "--input", "-"], payload);
    return r.ok ? ok("done") : r;
  }

  private async authenticatedLogin(): R<string> {
    if (this.login) return ok(this.login);
    const r = await h.fetchAuthenticatedLogin(this.runner);
    if (r.ok) this.login = r.value;
    return r;
  }

  private async createIncident(
    login: string,
    key: IdempotencyKey,
    title: string,
    body: string,
  ): R<IncidentOutcome> {
    const mine = await this.createIncidentIssue(title, body);
    if (!mine.ok) return mine;
    const after = await h.fetchOpenIncidents(this.runner);
    const winner = after.ok ? after.value.find((i) => i.number < mine.value) : undefined;
    if (!winner) return ok({ issue: mine.value, action: "created" });
    const msg = `Duplicate of #${winner.number}, opened by a concurrent trip.`;
    const closed = await this.gh(["issue", "close", String(mine.value), "--comment", msg]);
    if (!closed.ok) return closed;
    if (h.recorded(winner, h.idempotencyMarker(key), login))
      return ok({ issue: winner.number, action: "unchanged" });
    const r = await this.gh(["issue", "comment", String(winner.number), "--body-file", "-"], body);
    return r.ok ? ok({ issue: winner.number, action: "commented" }) : r;
  }

  private async createIncidentIssue(title: string, body: string): R<number> {
    const created = await this.ghLabelled(
      ["issue", "create", ...h.incidentIssueFlags(title)],
      body,
    );
    return created.ok ? h.parseIssueUrl(created.value) : created;
  }

  private ghLabelled(args: readonly string[], stdin?: string, env?: h.Env): R<string> {
    const gh = (argv: readonly string[]) => this.gh(argv, stdin, 30_000, env);
    return withLabels(args, gh, (flags) => gh(["label", "create", ...flags]));
  }

  private async gh(
    args: readonly string[],
    stdin?: string,
    timeoutMs = 30_000,
    env?: h.Env,
  ): R<string> {
    const r = await runOrFail(this.runner, {
      argv: ["gh", ...args],
      timeoutMs,
      ...(stdin === undefined ? {} : { stdin }),
      ...(env === undefined ? {} : { env }),
    });
    return r.exitCode === 0 && !r.timedOut ? ok(r.stdout) : err(classifyGhError(r));
  }
}
