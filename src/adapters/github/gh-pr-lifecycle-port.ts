/** F5/F10-compliant GitHub + Durability adapter for `shipwright pr`. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  PrCheckRun,
  PrCommentEntry,
  PrCommitEntry,
  PrInfo,
  PrLifecycleConfig,
  PrLifecyclePort,
  PrReviewEntry,
  PrStatusCheckEntry,
  RiskTierRules,
} from "../../contexts/integrations";
import { type Durability, idempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { commandAgent } from "../delivery/command-agent";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";
import { GhGithubWriter } from "./gh-github-writer";

const PR_EVENTS_RUN = "integrations:pr:events";

function parsePrInfoObject(obj: Record<string, unknown>): PrInfo {
  return {
    number: typeof obj.number === "number" ? obj.number : Number(obj.number ?? 0),
    title: typeof obj.title === "string" ? obj.title : "",
    body: typeof obj.body === "string" ? obj.body : "",
    state: typeof obj.state === "string" ? obj.state : "OPEN",
    headRefName: typeof obj.headRefName === "string" ? obj.headRefName : "",
    baseRefName: typeof obj.baseRefName === "string" ? obj.baseRefName : "",
    headRefOid: typeof obj.headRefOid === "string" ? obj.headRefOid : "",
    mergeStateStatus: typeof obj.mergeStateStatus === "string" ? obj.mergeStateStatus : "",
    reviewDecision: typeof obj.reviewDecision === "string" ? obj.reviewDecision : "",
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
    statusCheckRollup: Array.isArray(obj.statusCheckRollup)
      ? (obj.statusCheckRollup as PrStatusCheckEntry[])
      : [],
    reviews: Array.isArray(obj.reviews) ? (obj.reviews as PrReviewEntry[]) : [],
    commits: Array.isArray(obj.commits) ? (obj.commits as PrCommitEntry[]) : [],
    comments: Array.isArray(obj.comments) ? (obj.comments as PrCommentEntry[]) : [],
  };
}

function readJsonFile(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class GhPrLifecyclePort implements PrLifecyclePort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly writer: GhGithubWriter,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  get agent(): AgentRunner {
    return commandAgent(this.env, this.runner, this.durability, "pr-review");
  }

  nowMs(): number {
    return Date.now();
  }

  private repoDir(): string {
    return this.env.REPO_DIR || this.cwd();
  }

  readConfig(): PrLifecycleConfig {
    const cfg = readJsonFile(join(this.repoDir(), ".claude", "daemon-config.json"));
    const section = (cfg?.pr_lifecycle ?? {}) as Record<string, unknown>;
    const rawAuto = section.auto_merge_enabled;
    const autoMergeEnabled = rawAuto === true || rawAuto === "true";
    const rawDays = Number(section.stale_days ?? 14);
    const staleDays = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 14;
    return { autoMergeEnabled, staleDays };
  }

  readRiskTierRules(): RiskTierRules | null {
    const policy = readJsonFile(join(this.repoDir(), "config", "policy.json"));
    const rules = policy?.riskTierRules;
    return rules && typeof rules === "object" ? (rules as RiskTierRules) : null;
  }

  async getPrInfo(prNumber: string): Promise<Result<PrInfo, AdapterError>> {
    const fields =
      "number,title,body,state,headRefName,baseRefName,statusCheckRollup,reviews,commits,comments,createdAt,updatedAt,headRefOid,mergeStateStatus,reviewDecision";
    const res = await this.runner.run({
      argv: ["gh", "pr", "view", prNumber, "--json", fields],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return err({
        kind: "failed",
        message: res.stderr.trim() || `Failed to fetch PR #${prNumber}`,
      });
    }
    try {
      return ok(parsePrInfoObject(JSON.parse(res.stdout) as Record<string, unknown>));
    } catch {
      return err({ kind: "failed", message: `Invalid JSON for PR #${prNumber}` });
    }
  }

  async getPrDiff(prNumber: string): Promise<Result<string, AdapterError>> {
    const res = await this.runner.run({
      argv: ["gh", "pr", "diff", prNumber],
      timeoutMs: 20_000,
    });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "Failed to get PR diff" });
    }
    return ok(res.stdout);
  }

  async getPrChangedFiles(prNumber: string): Promise<readonly string[]> {
    const res = await this.runner.run({
      argv: ["gh", "pr", "diff", prNumber, "--name-only"],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0) return [];
    return res.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async getCommitCheckRuns(headSha: string): Promise<readonly PrCheckRun[] | null> {
    const repoRes = await this.runner.run({
      argv: ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
      timeoutMs: 10_000,
    });
    const slug = repoRes.exitCode === 0 ? repoRes.stdout.trim() : "";
    if (!slug) return null;
    const res = await this.runner.run({
      argv: ["gh", "api", `repos/${slug}/commits/${headSha}/check-runs`, "--jq", ".check_runs"],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) return [];
    try {
      const parsed = JSON.parse(res.stdout);
      return Array.isArray(parsed) ? (parsed as PrCheckRun[]) : [];
    } catch {
      return [];
    }
  }

  async listOpenAuthoredPrs(): Promise<Result<readonly PrInfo[], AdapterError>> {
    const fields = "number,title,state,createdAt,reviewDecision,statusCheckRollup";
    const res = await this.runner.run({
      argv: ["gh", "pr", "list", "--state", "open", "--search", "author:@me", "--json", fields],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "gh pr list failed" });
    }
    try {
      const rows = JSON.parse(res.stdout) as readonly Record<string, unknown>[];
      return ok(rows.map(parsePrInfoObject));
    } catch {
      return err({ kind: "failed", message: "gh pr list gave no valid JSON" });
    }
  }

  async commentOnPr(prNumber: number, body: string): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, `pr:comment:${prNumber}`, async (fence) => {
      const key = idempotencyKey("pr-comment", String(prNumber), String(Date.now()));
      const r = await this.writer.commentOnPr(fence, key, prNumber, body);
      return r.ok ? ok(undefined) : r;
    });
  }

  async mergePrSquash(prNumber: number): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, `pr:merge:${prNumber}`, async (fence) => {
      const key = idempotencyKey("pr-merge", String(prNumber), String(Date.now()));
      const r = await this.writer.mergePullRequestSquash(fence, key, prNumber);
      return r.ok ? ok(undefined) : r;
    });
  }

  async closePr(prNumber: number): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, `pr:close:${prNumber}`, async (fence) => {
      const key = idempotencyKey("pr-close", String(prNumber), String(Date.now()));
      const r = await this.writer.closePullRequest(fence, key, prNumber, false);
      return r.ok ? ok(undefined) : r;
    });
  }

  async commentOnIssue(issueNumber: number, body: string): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, `pr:issue-feedback:${issueNumber}`, async (fence) => {
      const key = idempotencyKey("pr-issue-feedback", String(issueNumber), String(Date.now()));
      const r = await this.writer.commentOnIssue(fence, key, issueNumber, body);
      return r.ok ? ok(undefined) : r;
    });
  }

  async emitEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, PR_EVENTS_RUN, async (fence) => {
      await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type,
        data,
      });
      return ok(undefined);
    }).catch(() => {});
  }
}

export function buildPrLifecyclePort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string,
): GhPrLifecyclePort {
  const runner = new BunProcessRunner();
  return new GhPrLifecyclePort(
    runner,
    new GhGithubWriter(runner, durability.sideEffects, env),
    durability,
    env,
    cwd,
  );
}
