// The only file allowed to run `gh` write subcommands (rule F10, tools/arch/rules/f10-*.yml).
// Run-scoped writes (StewardWriter, DaemonGithubWriter) require a live FenceToken + IdempotencyKey
// validated against SideEffects before reconciling/acting on GitHub. System-wide incident writes
// (`ensureIncident`) reconcile on the IdempotencyKey marker in the open incident.
import type { StewardWriter, WriteOutcome } from "../../contexts/delivery";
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
import { ghGet, markedBy } from "./gh-steward-reader";
import * as h from "./gh-writer-helpers";

export {
  INCIDENT_LABEL,
  idempotencyMarker,
  MAX_BODY_CHARS,
  MAX_TITLE_CHARS,
} from "./gh-writer-helpers";

export class GhGithubWriter implements GithubWriter, StewardWriter, DaemonGithubWriter {
  private login: string | undefined;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly sideEffects?: SideEffects,
  ) {}

  async ensureIncident(
    key: IdempotencyKey,
    report: IncidentReport,
  ): Promise<Result<IncidentOutcome, AdapterError>> {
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
  ): Promise<Result<WriteOutcome, AdapterError>> {
    const list = `${h.STEWARD_REPO}/pulls/${pr}/comments`;
    return this.fencedOutcome(fence, key, () =>
      this.postOnce(key, list, `${list}/${threadId}/replies`, body),
    );
  }

  commentOnPull(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    body: string,
  ): Promise<Result<WriteOutcome, AdapterError>> {
    const path = `${h.STEWARD_REPO}/issues/${pr}/comments`;
    return this.fencedOutcome(fence, key, () => this.postOnce(key, path, path, body));
  }

  rerunJob(
    fence: FenceToken,
    key: IdempotencyKey,
    jobId: number,
  ): Promise<Result<WriteOutcome, AdapterError>> {
    return this.fencedOutcome(fence, key, async () => {
      const status = await ghGet(this.runner, `${h.STEWARD_REPO}/actions/jobs/${jobId}`, ".status");
      if (!status.ok) return status;
      if (status.value.trim() !== "completed") return ok("unchanged");
      const r = await this.gh([
        "api",
        "-X",
        "POST",
        `${h.STEWARD_REPO}/actions/jobs/${jobId}/rerun`,
      ]);
      return r.ok ? ok("done") : r;
    });
  }

  pushCommit(
    fence: FenceToken,
    key: IdempotencyKey,
    repoDir: string,
    branch: string,
    sha: string,
  ): Promise<Result<WriteOutcome, AdapterError>> {
    if (!h.FULL_SHA.test(sha) || !h.BRANCH_NAME.test(branch)) {
      return Promise.resolve(
        err({ kind: "failed", message: `refusing push of ${sha} to ${branch}` }),
      );
    }
    return this.fencedOutcome(fence, key, () => h.pushGitRef(this.runner, repoDir, branch, sha));
  }

  updateIssueLabels(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    labels: IssueLabelUpdate,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>> {
    const flags = h.labelFlags(labels);
    if (flags.length === 0) return Promise.resolve(ok("unchanged"));
    return this.fencedGh(fence, key, ["issue", "edit", String(issue), ...flags]);
  }

  commentOnIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    body: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>> {
    return this.fencedGh(
      fence,
      key,
      ["issue", "comment", String(issue), "--body-file", "-"],
      h.withMarker(body, key),
    );
  }

  closeIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    issue: number,
    comment?: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>> {
    const args = ["issue", "close", String(issue), ...(comment ? ["--comment", comment] : [])];
    return this.fencedGh(fence, key, args);
  }

  closePullRequest(
    fence: FenceToken,
    key: IdempotencyKey,
    pr: number,
    deleteBranch: boolean,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>> {
    const args = ["pr", "close", String(pr), ...(deleteBranch ? ["--delete-branch"] : [])];
    return this.fencedGh(fence, key, args);
  }

  createPatrolIssue(
    fence: FenceToken,
    key: IdempotencyKey,
    input: NewPatrolIssue,
  ): Promise<Result<IncidentOutcome, AdapterError>> {
    const onDone = (res: Readonly<Record<string, unknown>> | undefined): IncidentOutcome => ({
      issue: typeof res?.issue === "number" ? res.issue : 0,
      action: "unchanged",
    });
    return h.runFencedWrite(this.sideEffects, fence, key, onDone, async () => {
      const labels = input.labels.flatMap((l) => (l.trim() ? ["--label", l.trim()] : []));
      const title = `--title=${input.title.slice(0, h.MAX_TITLE_CHARS)}`;
      const created = await this.gh(
        ["issue", "create", title, "--body-file", "-", ...labels],
        h.withMarker(input.body, key),
      );
      if (!created.ok) return created;
      const parsed = h.parseIssueUrl(created.value);
      const issue = parsed.ok ? parsed.value : 0;
      return ok({ value: { issue, action: "created" }, record: { issue, action: "created" } });
    });
  }

  private fencedGh(
    fence: FenceToken,
    key: IdempotencyKey,
    args: readonly string[],
    stdin?: string,
  ): Promise<Result<DaemonWriteOutcome, AdapterError>> {
    return this.fencedOutcome(fence, key, async () => {
      const r = await this.gh(args, stdin);
      return r.ok ? ok("done") : r;
    });
  }

  private fencedOutcome(
    fence: FenceToken,
    key: IdempotencyKey,
    act: () => Promise<Result<WriteOutcome, AdapterError>>,
  ): Promise<Result<WriteOutcome, AdapterError>> {
    return h.runFencedWrite(
      this.sideEffects,
      fence,
      key,
      () => "unchanged" as const,
      async () => {
        const outcome = await act();
        return outcome.ok
          ? ok({ value: outcome.value, record: { outcome: outcome.value } })
          : outcome;
      },
    );
  }

  private async postOnce(
    key: IdempotencyKey,
    listPath: string,
    postPath: string,
    body: string,
  ): Promise<Result<WriteOutcome, AdapterError>> {
    const me = await this.authenticatedLogin();
    if (!me.ok) return me;
    const seen = await markedBy(this.runner, listPath, me.value, h.idempotencyMarker(key));
    if (!seen.ok) return seen;
    if (seen.value) return ok("unchanged");
    const payload = JSON.stringify({ body: h.withMarker(body, key) });
    const r = await this.gh(["api", "-X", "POST", postPath, "--input", "-"], payload);
    return r.ok ? ok("done") : r;
  }

  private async authenticatedLogin(): Promise<Result<string, AdapterError>> {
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
  ): Promise<Result<IncidentOutcome, AdapterError>> {
    const mine = await this.createIncidentIssue(title, body);
    if (!mine.ok) return mine;
    const after = await h.fetchOpenIncidents(this.runner);
    const winner = after.ok ? after.value.find((i) => i.number < mine.value) : undefined;
    if (!winner) return ok({ issue: mine.value, action: "created" });
    const msg = `Duplicate of #${winner.number}, opened by a concurrent trip.`;
    const closed = await this.gh(["issue", "close", String(mine.value), "--comment", msg]);
    if (!closed.ok) return closed;
    if (h.recorded(winner, h.idempotencyMarker(key), login)) {
      return ok({ issue: winner.number, action: "unchanged" });
    }
    const r = await this.gh(["issue", "comment", String(winner.number), "--body-file", "-"], body);
    return r.ok ? ok({ issue: winner.number, action: "commented" }) : r;
  }

  private async createIncidentIssue(
    title: string,
    body: string,
  ): Promise<Result<number, AdapterError>> {
    const titleFlag = `--title=${title.slice(0, h.MAX_TITLE_CHARS)}`;
    const args = ["issue", "create", titleFlag, "--body-file", "-", "--label", h.INCIDENT_LABEL];
    let created = await this.gh(args, body);
    if (!created.ok && h.labelMissing(created.error.message)) {
      const label = await this.gh([
        "label",
        "create",
        h.INCIDENT_LABEL,
        "--color",
        "B60205",
        "--description",
        "Shipwright circuit-breaker incident",
      ]);
      if (!label.ok && !/already exists/i.test(label.error.message)) return label;
      created = await this.gh(args, body);
    }
    return created.ok ? h.parseIssueUrl(created.value) : created;
  }

  private async gh(args: readonly string[], stdin?: string): Promise<Result<string, AdapterError>> {
    const r = await runOrFail(this.runner, {
      argv: ["gh", ...args],
      timeoutMs: 30_000,
      ...(stdin === undefined ? {} : { stdin }),
    });
    return r.exitCode === 0 && !r.timedOut ? ok(r.stdout) : err(classifyGhError(r));
  }
}
