/** GitHub side of split issues (ADR-0064). Reads through `gh`; every write through the fenced writer. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { checkIntake, type SafetyPorts } from "../../contexts/orchestration";
import {
  type RunCost,
  SPLIT_BUDGET_USD,
  SPLIT_LABELS,
  type SplitIssue,
  type SplitPort,
} from "../../contexts/planning";
import {
  type Durability,
  type FenceToken,
  type IdempotencyKey,
  idempotencyKey,
} from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import type { RunEvent } from "../../shared/kernel/run-history";
import { withStateLease } from "../state/state-lease";
import type { GhGithubWriter } from "./gh-github-writer";
import { runGhJson } from "./gh-json";
import { ghGet, parseLines } from "./gh-steward-reader";

const LIST_LIMIT = 1000;
/** No new split while this many pieces are open. */
const MAX_OPEN_PIECES = 24;
const LEASE_MS = 120_000;
const FIELDS = "number,title,body,state,stateReason,labels";
const RUN_ID = /^<!-- SHIPWRIGHT-RUN-ID: (\d{1,20}) -->\r?$/gm;

const GhIssue = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  stateReason: z.string().nullish(),
  labels: z.array(z.object({ name: z.string() })),
});
const Comment = z.object({ body: z.string().nullable(), login: z.string(), type: z.string() });

const toIssue = (i: z.infer<typeof GhIssue>): SplitIssue => ({
  number: i.number,
  title: i.title,
  body: i.body ?? "",
  open: i.state === "OPEN",
  completed: i.state === "CLOSED" && i.stateReason === "COMPLETED",
  labels: i.labels.map((l) => l.name),
});

const LABEL_TEXT: Readonly<Record<keyof typeof SPLIT_LABELS, string>> = {
  allowed: `Shipwright may split this issue into small ones (up to $${SPLIT_BUDGET_USD})`,
  parent: "Shipwright works this issue off piece by piece",
  piece: "One piece of a split issue",
  started: "This piece was handed to the pipeline",
  stuck: "A split issue that waits for a person",
};

type Write =
  "createPatrolIssue" | "updateIssueLabels" | "commentOnIssue" | "closeIssue" | "ensureLabel";

export interface SplitPortParts {
  readonly runner: ProcessRunner;
  readonly durability: Durability;
  readonly writer: Pick<GhGithubWriter, Write>;
  readonly safety: () => Pick<SafetyPorts, "issues">;
  readonly events: () => Promise<readonly RunEvent[]>;
  readonly botLogin: string | undefined;
}

/** What a run left in the shared event log when it ended, or when it began to wait for a person. */
export function toRunCosts(events: readonly RunEvent[]): readonly RunCost[] {
  return events
    .filter((e) => e.type === "pipeline.completed" || e.type === "pipeline.waiting")
    .map((e) => ({
      issue: Number(e.issue),
      runId: typeof e.gh_run_id === "string" ? e.gh_run_id : null,
      costUsd: e.cost_usd ?? null,
      waiting: e.type === "pipeline.waiting",
    }));
}

export class GhSplitPort implements SplitPort {
  constructor(private readonly on: SplitPortParts) {}

  async issue(number: number): Promise<Result<SplitIssue, AdapterError>> {
    const argv = ["gh", "issue", "view", String(number), "--json", FIELDS];
    const res = await runGhJson(this.on.runner, argv, GhIssue);
    return res.ok ? ok(toIssue(res.value)) : res;
  }

  async labelled(label: string): Promise<Result<readonly SplitIssue[], AdapterError>> {
    const argv = ["gh", "issue", "list", "--label", label, "--state", "all"];
    argv.push("--limit", String(LIST_LIMIT), "--json", FIELDS);
    const res = await runGhJson(this.on.runner, argv, z.array(GhIssue));
    if (!res.ok) return res;
    if (res.value.length >= LIST_LIMIT)
      return err({ kind: "failed", message: `more than ${LIST_LIMIT} issues carry ${label}` });
    return ok(res.value.map(toIssue));
  }

  async announcedRuns(issue: number): Promise<Result<readonly string[], AdapterError>> {
    const path = `repos/{owner}/{repo}/issues/${issue}/comments?per_page=100`;
    const jq = '.[] | {body, login: (.user.login // ""), type: (.user.type // "")}';
    const res = await ghGet(this.on.runner, path, jq, true);
    if (!res.ok) return res;
    const rows = parseLines(res.value, Comment);
    if (!rows.ok) return rows;
    const bot = this.on.botLogin || "github-actions[bot]";
    const own = rows.value.filter((c) => c.login === bot && c.type === "Bot");
    return ok(own.flatMap((c) => [...(c.body ?? "").matchAll(RUN_ID)].map((m) => String(m[1]))));
  }

  async runCosts(): Promise<readonly RunCost[]> {
    return toRunCosts(await this.on.events());
  }

  async refusedByIntake(titles: readonly string[]): Promise<Result<string | null, AdapterError>> {
    const cap = MAX_OPEN_PIECES - titles.length + 1;
    for (const title of titles) {
      const gate = await checkIntake(this.on.safety(), title, SPLIT_LABELS.piece, cap);
      if (!gate.ok) return gate;
      const { allowed, duplicateOf, openAuto } = gate.value;
      if (duplicateOf !== null) return ok(`#${duplicateOf} is already open for "${title}"`);
      if (!allowed) return ok(`${openAuto} pieces of split issues are already open`);
    }
    return ok(null);
  }

  /** One lease and one fresh key for each call: the same step may be needed again on another day. */
  private write<T>(
    name: string,
    act: (fence: FenceToken, key: IdempotencyKey) => Promise<Result<T, AdapterError>>,
  ): Promise<Result<T, AdapterError>> {
    const key = idempotencyKey("split", name, randomUUID());
    return withStateLease(this.on.durability, "planning:split", (fence) => act(fence, key), {
      leaseMs: LEASE_MS,
    });
  }

  private async done(res: Promise<Result<unknown, AdapterError>>) {
    const r = await res;
    return r.ok ? ok(undefined) : r;
  }

  async ensureLabels(): Promise<Result<void, AdapterError>> {
    for (const [name, label] of Object.entries(SPLIT_LABELS)) {
      const text = LABEL_TEXT[name as keyof typeof SPLIT_LABELS];
      const made = await this.write("label", (f, k) =>
        this.on.writer.ensureLabel(f, k, label, text),
      );
      if (!made.ok) return made;
    }
    return ok(undefined);
  }

  async createIssue(title: string, body: string, labels: readonly string[]) {
    const made = await this.write("create", (f, k) =>
      this.on.writer.createPatrolIssue(f, k, { title, body, labels }),
    );
    if (!made.ok) return made;
    return made.value.issue > 0
      ? ok(made.value.issue)
      : err({ kind: "failed" as const, message: "GitHub did not say which issue it created" });
  }

  relabel(issue: number, add: readonly string[], remove: readonly string[]) {
    const set = this.write("labels", (f, k) =>
      this.on.writer.updateIssueLabels(f, k, issue, { add, remove }),
    );
    return this.done(set);
  }

  comment(issue: number, body: string) {
    return this.done(
      this.write("comment", (f, k) => this.on.writer.commentOnIssue(f, k, issue, body)),
    );
  }

  close(issue: number, comment: string) {
    return this.done(
      this.write("close", (f, k) => this.on.writer.closeIssue(f, k, issue, comment)),
    );
  }
}
