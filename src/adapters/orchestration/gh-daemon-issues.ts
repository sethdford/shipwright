import { z } from "zod";
import type { DaemonIssue, DaemonIssueSource } from "../../contexts/orchestration";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { ok, type Result } from "../../shared/kernel/result";
import { runGhJson } from "../github/gh-json";

const IssueListSchema = z.array(
  z.object({
    number: z.number().int(),
    title: z.string(),
    body: z.string().nullable().optional(),
    createdAt: z.string().optional(),
    labels: z.array(z.object({ name: z.string() })).optional(),
  }),
);

const IssueStateSchema = z.object({ state: z.string() });

const IssueNowSchema = z.object({ title: z.string(), closedAt: z.string().nullable() });

const IssueWantedSchema = z.object({
  state: z.string(),
  labels: z.array(z.object({ name: z.string() })),
});

const DraftPrSchema = z.array(
  z.object({
    number: z.number().int(),
    title: z.string().optional(),
    headRefName: z.string().optional(),
  }),
);

/** Read-only GitHub issue/PR queries for `shipwright daemon` (all writes live in `GhGithubWriter`). */
export class GhDaemonIssueSource implements DaemonIssueSource {
  constructor(private readonly runner: ProcessRunner) {}

  async listOpenIssues(
    watchLabel: string,
    limit: number,
  ): Promise<Result<readonly DaemonIssue[], AdapterError>> {
    const argv = [
      "gh",
      "issue",
      "list",
      "--state",
      "open",
      "--label",
      watchLabel,
      "--json",
      "number,title,body,labels,createdAt",
      "--limit",
      String(limit),
    ];
    const res = await runGhJson(this.runner, argv, IssueListSchema);
    if (!res.ok) return res;
    return ok(
      res.value.map((i) => ({
        number: i.number,
        title: i.title,
        body: i.body ?? "",
        labels: (i.labels ?? []).map((l) => l.name),
        ...(i.createdAt ? { createdAt: i.createdAt } : {}),
      })),
    );
  }

  async isIssueClosed(issueNum: number): Promise<Result<boolean, AdapterError>> {
    const res = await runGhJson(
      this.runner,
      ["gh", "issue", "view", String(issueNum), "--json", "state"],
      IssueStateSchema,
    );
    if (!res.ok) return res;
    return ok(res.value.state.toUpperCase() === "CLOSED");
  }

  async issueNow(issueNum: number) {
    const argv = ["gh", "issue", "view", String(issueNum), "--json", "title,closedAt"];
    return runGhJson(this.runner, argv, IssueNowSchema);
  }

  async isIssueWanted(
    issueNum: number,
    watchLabel: string,
  ): Promise<Result<boolean, AdapterError>> {
    const argv = ["gh", "issue", "view", String(issueNum), "--json", "state,labels"];
    const res = await runGhJson(this.runner, argv, IssueWantedSchema);
    if (!res.ok) return res;
    const { state, labels } = res.value;
    // GitHub finds labels in any case, so the list that queued the issue did too.
    const wanted = labels.some((l) => l.name.toLowerCase() === watchLabel.toLowerCase());
    return ok(wanted && state.toUpperCase() === "OPEN");
  }

  async isPrMerged(pr: number): Promise<Result<boolean, AdapterError>> {
    const argv = ["gh", "pr", "view", String(pr), "--json", "state"];
    const res = await runGhJson(this.runner, argv, IssueStateSchema);
    return res.ok ? ok(res.value.state.toUpperCase() === "MERGED") : res;
  }

  async findDraftPrForIssue(issueNum: number): Promise<Result<number | null, AdapterError>> {
    const res = await runGhJson(
      this.runner,
      ["gh", "pr", "list", "--state", "open", "--draft", "--json", "number,title,headRefName"],
      DraftPrSchema,
    );
    if (!res.ok) return res;
    const match = res.value.find(
      (pr) => pr.headRefName?.includes(`issue-${issueNum}`) || pr.title?.includes(`#${issueNum}`),
    );
    return ok(match?.number ?? null);
  }
}
