import { z } from "zod";
import type {
  CommitCheckRun,
  PrInfo,
  PrLifecycleReader,
  PrListItem,
} from "../../contexts/integrations";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyGhError, runGhJson } from "./gh-json";

const CheckItem = z.object({
  state: z.string().optional(),
  conclusion: z.string().optional(),
});

const ReviewItem = z.object({
  state: z.string(),
  submittedAt: z.string().optional(),
});

const CommitItem = z.object({
  committedDate: z.string().optional(),
});

const RawPrInfo = z.object({
  number: z.number(),
  title: z.string().default(""),
  body: z.string().nullable().optional(),
  state: z.string().default("OPEN"),
  headRefName: z.string().default(""),
  baseRefName: z.string().default("main"),
  headRefOid: z.string().optional(),
  mergeStateStatus: z.string().optional(),
  reviewDecision: z.string().nullable().optional(),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
  statusCheckRollup: z.array(CheckItem).optional(),
  reviews: z.array(ReviewItem).optional(),
  commits: z.array(CommitItem).optional(),
});

const RawPrListItem = z.object({
  number: z.number(),
  title: z.string().default(""),
  state: z.string().default("OPEN"),
  createdAt: z.string().default(""),
  reviewDecision: z.string().nullable().optional(),
  statusCheckRollup: z.array(CheckItem).optional(),
});

const RawCheckRuns = z.object({
  check_runs: z
    .array(
      z.object({
        status: z.string().default("completed"),
        conclusion: z.string().nullable().optional(),
      }),
    )
    .default([]),
});

const PR_FIELDS =
  "number,title,body,state,headRefName,baseRefName,statusCheckRollup,reviews,commits,createdAt,updatedAt,headRefOid,mergeStateStatus,reviewDecision";

/** Read-only GitHub PR reader for `shipwright pr`. All writes live in `GhGithubWriter` (F10). */
export class GhPrLifecycleReader implements PrLifecycleReader {
  constructor(private readonly runner: ProcessRunner) {}

  async getPrInfo(prNumber: number): Promise<Result<PrInfo, AdapterError>> {
    const res = await runGhJson(
      this.runner,
      ["gh", "pr", "view", String(prNumber), "--json", PR_FIELDS],
      RawPrInfo,
    );
    if (!res.ok) return res;
    const p = res.value;
    const commits = p.commits ?? [];
    const latestCommitDate = commits[commits.length - 1]?.committedDate ?? "";
    return ok({
      number: p.number,
      title: p.title,
      body: p.body ?? "",
      state: p.state,
      headRefName: p.headRefName,
      baseRefName: p.baseRefName,
      headRefOid: p.headRefOid ?? "",
      mergeStateStatus: p.mergeStateStatus ?? "UNKNOWN",
      reviewDecision: p.reviewDecision ?? "PENDING",
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      statusCheckRollup: p.statusCheckRollup ?? [],
      reviews: p.reviews ?? [],
      latestCommitDate,
    });
  }

  async getPrDiff(prNumber: number): Promise<Result<string, AdapterError>> {
    const res = await runOrFail(this.runner, {
      argv: ["gh", "pr", "diff", String(prNumber)],
      timeoutMs: 30_000,
    });
    return res.exitCode === 0 && !res.timedOut ? ok(res.stdout) : err(classifyGhError(res));
  }

  async getPrChangedFiles(prNumber: number): Promise<Result<readonly string[], AdapterError>> {
    const res = await runOrFail(this.runner, {
      argv: ["gh", "pr", "diff", String(prNumber), "--name-only"],
      timeoutMs: 30_000,
    });
    if (res.exitCode !== 0 || res.timedOut) return err(classifyGhError(res));
    return ok(
      res.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  async listOpenPrs(): Promise<Result<readonly PrListItem[], AdapterError>> {
    const res = await runGhJson(
      this.runner,
      [
        "gh",
        "pr",
        "list",
        "--state",
        "open",
        "--search",
        "author:@me",
        "--json",
        "number,title,state,createdAt,reviewDecision,statusCheckRollup",
      ],
      z.array(RawPrListItem),
    );
    if (!res.ok) return res;
    return ok(
      res.value.map((item) => ({
        number: item.number,
        title: item.title,
        state: item.state,
        createdAt: item.createdAt,
        reviewDecision: item.reviewDecision ?? "PENDING",
        statusCheckRollup: item.statusCheckRollup ?? [],
      })),
    );
  }

  async getRepoNameWithOwner(): Promise<Result<string | null, AdapterError>> {
    const res = await runOrFail(this.runner, {
      argv: ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0 || res.timedOut) return ok(null);
    const trimmed = res.stdout.trim();
    return ok(trimmed.length > 0 ? trimmed : null);
  }

  async getCommitCheckRuns(
    ownerRepo: string,
    headSha: string,
  ): Promise<Result<readonly CommitCheckRun[], AdapterError>> {
    const res = await runGhJson(
      this.runner,
      ["gh", "api", `repos/${ownerRepo}/commits/${headSha}/check-runs`],
      RawCheckRuns,
    );
    if (!res.ok) return ok([]);
    return ok(
      res.value.check_runs.map((r) => ({ status: r.status, conclusion: r.conclusion ?? null })),
    );
  }
}
