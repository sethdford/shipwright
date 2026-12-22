import {
  buildCheckRun,
  buildComment,
  buildInlineComment,
  buildIssue,
  buildPull,
  buildReview,
  buildWorkflowRun,
} from "./store-builders";
import type {
  AddCheckRunInput,
  AddCommentInput,
  AddInlineInput,
  AddReviewInput,
  AddWorkflowRunInput,
  CreateIssueInput,
  CreatePullInput,
} from "./store-inputs";
import type {
  TwinCheckRun,
  TwinComment,
  TwinCommitStatus,
  TwinEvent,
  TwinInlineComment,
  TwinIssue,
  TwinLabel,
  TwinOptions,
  TwinPull,
  TwinReview,
  TwinWorkflowRun,
} from "./types";

/**
 * In-memory state store for the GitHub digital twin (#8637).
 * Issues and PRs share one monotonic number space, matching GitHub's model.
 */
export class GithubTwinStore {
  readonly repo: string;
  readonly login: string;
  readonly events: TwinEvent[] = [];
  private readonly clock: () => number;
  private readonly labels = new Map<string, TwinLabel>();
  private readonly issues = new Map<number, TwinIssue>();
  private readonly pulls = new Map<number, TwinPull>();
  private readonly checks: TwinCheckRun[] = [];
  private readonly statuses: TwinCommitStatus[] = [];
  private readonly runs: TwinWorkflowRun[] = [];
  private readonly perms = new Map<string, string>();
  private readonly diffs = new Map<string, string>();
  private readonly branches = new Map<string, string>();
  private nextNumber = 1;
  private nextId = 1000;

  constructor(opts: TwinOptions = {}) {
    this.repo = opts.repo ?? "owner/repo";
    this.login = opts.login ?? "shipwright-bot";
    this.clock = opts.now ?? (() => Date.parse("2026-10-16T12:00:00Z"));
    for (const [user, perm] of Object.entries(opts.permissions ?? {})) {
      this.perms.set(user.toLowerCase(), perm);
    }
    this.perms.set(this.login.toLowerCase(), "write");
  }

  nowIso(): string {
    return new Date(this.clock()).toISOString();
  }

  private record(kind: string, detail: Readonly<Record<string, unknown>>): void {
    this.events.push({ kind, at: this.nowIso(), detail });
  }

  private ensureLabels(names: readonly string[]): void {
    for (const name of names) if (!this.labels.has(name)) this.createLabel(name);
  }

  createLabel(name: string, color = "ededed", description = ""): TwinLabel {
    const label: TwinLabel = { name, color, description };
    this.labels.set(name, label);
    this.record("label.create", { name });
    return label;
  }

  hasLabel(name: string): boolean {
    return this.labels.has(name);
  }

  listLabels(): readonly TwinLabel[] {
    return [...this.labels.values()];
  }

  setPermission(login: string, permission: string): void {
    this.perms.set(login.toLowerCase(), permission);
  }

  getPermission(login: string): string {
    return this.perms.get(login.toLowerCase()) ?? "none";
  }

  setDiff(base: string, head: string, patch: string): void {
    this.diffs.set(`${base}..${head}`, patch);
  }

  getDiff(base: string, head: string): string | undefined {
    return this.diffs.get(`${base}..${head}`);
  }

  setBranchHead(branch: string, sha: string): void {
    this.branches.set(branch, sha);
    this.record("git.push", { branch, sha });
  }

  getBranchHead(branch: string): string | undefined {
    return this.branches.get(branch);
  }

  createIssue(input: CreateIssueInput): TwinIssue {
    const num = this.nextNumber++;
    this.ensureLabels(input.labels ?? []);
    const issue = buildIssue(num, input, this.login, this.nowIso());
    this.issues.set(num, issue);
    this.record("issue.create", { number: num, title: issue.title, labels: issue.labels });
    return issue;
  }

  getIssue(num: number): TwinIssue | undefined {
    return this.issues.get(num);
  }

  listIssues(filter: { state?: "open" | "closed" | "all"; label?: string } = {}): TwinIssue[] {
    const state = filter.state ?? "open";
    return [...this.issues.values()]
      .filter((i) => state === "all" || i.state === state)
      .filter((i) => !filter.label || i.labels.includes(filter.label))
      .sort((a, b) => a.number - b.number);
  }

  closeIssue(num: number, comment?: string): TwinIssue | undefined {
    const cur = this.issues.get(num);
    if (!cur) return undefined;
    if (comment) this.commentOnIssue(num, { body: comment });
    const fresh = this.issues.get(num) ?? cur;
    const updated: TwinIssue = { ...fresh, state: "closed", closedAt: this.nowIso() };
    this.issues.set(num, updated);
    this.record("issue.close", { number: num });
    return updated;
  }

  addIssueLabel(num: number, label: string): TwinIssue | undefined {
    const cur = this.issues.get(num);
    if (!cur) return undefined;
    this.ensureLabels([label]);
    const labels = cur.labels.includes(label) ? cur.labels : [...cur.labels, label];
    const updated: TwinIssue = { ...cur, labels };
    this.issues.set(num, updated);
    this.record("issue.label", { number: num, label });
    return updated;
  }

  removeIssueLabel(num: number, label: string): TwinIssue | undefined {
    const cur = this.issues.get(num);
    if (!cur) return undefined;
    const updated: TwinIssue = { ...cur, labels: cur.labels.filter((l) => l !== label) };
    this.issues.set(num, updated);
    this.record("issue.unlabel", { number: num, label });
    return updated;
  }

  commentOnIssue(num: number, input: AddCommentInput): TwinComment | undefined {
    const comment = buildComment(this.nextId++, input, this.login, this.nowIso());
    const issue = this.issues.get(num);
    if (issue) {
      this.issues.set(num, { ...issue, comments: [...issue.comments, comment] });
      this.record("issue.comment", { number: num, id: comment.id, author: comment.author });
      return comment;
    }
    const pull = this.pulls.get(num);
    if (!pull) return undefined;
    this.pulls.set(num, { ...pull, comments: [...pull.comments, comment] });
    this.record("pull.comment", { number: num, id: comment.id, author: comment.author });
    return comment;
  }

  createPull(input: CreatePullInput): TwinPull {
    const num = this.nextNumber++;
    this.ensureLabels(input.labels ?? []);
    const pull = buildPull(num, input, this.login, this.nowIso());
    this.pulls.set(num, pull);
    this.branches.set(input.headRef, input.headSha);
    this.record("pull.create", { number: num, headRef: input.headRef, headSha: input.headSha });
    return pull;
  }

  setPullHead(num: number, headSha: string): void {
    const cur = this.pulls.get(num);
    if (!cur) return;
    this.pulls.set(num, { ...cur, headSha });
    this.setBranchHead(cur.headRef, headSha);
  }

  getPull(num: number): TwinPull | undefined {
    return this.pulls.get(num);
  }

  listPulls(state: "open" | "closed" | "all" = "open"): TwinPull[] {
    return [...this.pulls.values()]
      .filter((p) =>
        state === "all" ? true : state === "open" ? p.state === "open" : p.state !== "open",
      )
      .sort((a, b) => a.number - b.number);
  }

  mergePull(num: number, mergeSha: string, mergedAt = this.nowIso()): TwinPull | undefined {
    const cur = this.pulls.get(num);
    if (!cur) return undefined;
    const updated: TwinPull = { ...cur, state: "merged", mergeSha, mergedAt, closedAt: mergedAt };
    this.pulls.set(num, updated);
    this.record("pull.merge", { number: num, mergeSha });
    return updated;
  }

  closePull(num: number, closedAt = this.nowIso()): TwinPull | undefined {
    const cur = this.pulls.get(num);
    if (!cur) return undefined;
    const updated: TwinPull = { ...cur, state: "closed", closedAt };
    this.pulls.set(num, updated);
    this.record("pull.close", { number: num });
    return updated;
  }

  addPullReview(num: number, input: AddReviewInput): TwinReview | undefined {
    const cur = this.pulls.get(num);
    if (!cur) return undefined;
    const review = buildReview(this.nextId++, input, this.login, this.nowIso());
    this.pulls.set(num, { ...cur, reviews: [...cur.reviews, review] });
    this.record("pull.review", { number: num, id: review.id, state: review.state });
    return review;
  }

  addInlineComment(num: number, input: AddInlineInput): TwinInlineComment | undefined {
    const cur = this.pulls.get(num);
    if (!cur) return undefined;
    const item = buildInlineComment(this.nextId++, input, this.login, this.nowIso());
    this.pulls.set(num, { ...cur, inlineComments: [...cur.inlineComments, item] });
    this.record("pull.inline_comment", { number: num, id: item.id, inReplyTo: item.inReplyTo });
    return item;
  }

  addCheckRun(input: AddCheckRunInput): TwinCheckRun {
    const run = buildCheckRun(this.nextId++, input);
    this.checks.unshift(run);
    this.record("check_run.add", { id: run.id, name: run.name, status: run.status });
    return run;
  }

  listCheckRuns(sha: string): readonly TwinCheckRun[] {
    return this.checks.filter((c) => c.headSha === sha);
  }

  getCheckRun(jobId: number): TwinCheckRun | undefined {
    return this.checks.find((c) => c.id === jobId);
  }

  rerunJob(jobId: number): TwinCheckRun | undefined {
    const idx = this.checks.findIndex((c) => c.id === jobId);
    const existing = idx >= 0 ? this.checks[idx] : undefined;
    if (!existing) return undefined;
    const updated: TwinCheckRun = { ...existing, status: "queued", conclusion: null };
    this.checks[idx] = updated;
    this.record("job.rerun", { jobId });
    return updated;
  }

  setCommitStatus(input: TwinCommitStatus): void {
    this.statuses.unshift(input);
    this.record("status.set", { context: input.context, state: input.state });
  }

  listCommitStatuses(sha: string): readonly TwinCommitStatus[] {
    return this.statuses.filter((s) => s.headSha === sha);
  }

  addWorkflowRun(input: AddWorkflowRunInput): TwinWorkflowRun {
    const run = buildWorkflowRun(this.nextId++, input, this.nowIso());
    this.runs.unshift(run);
    this.record("workflow_run.add", { databaseId: run.databaseId, workflow: run.workflow });
    return run;
  }

  listWorkflowRuns(workflow: string, limit: number): readonly TwinWorkflowRun[] {
    return this.runs.filter((r) => r.workflow === workflow).slice(0, limit);
  }
}
