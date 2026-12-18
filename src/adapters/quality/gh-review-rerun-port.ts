/** F5 & F10-compliant GitHub adapter for `shipwright review-rerun` using GhGithubWriter + Durability. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_RERUN_MARKER,
  type ReviewCheckRun,
  type ReviewRerunPort,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { GhGithubWriter } from "../github/gh-github-writer";
import { withStateLease } from "../state/state-lease";

const REVIEW_RERUN_STREAM = "quality:review-rerun";

interface PolicyShape {
  codeReviewAgent?: {
    rerunMarker?: string;
    timeoutMinutes?: number;
  };
}

export class GhReviewRerunPort implements ReviewRerunPort {
  private readonly writer: GhGithubWriter;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {
    this.writer = new GhGithubWriter(runner, durability.sideEffects, env);
  }

  private policyPath(): string {
    return join(this.env.REPO_DIR || this.cwd(), "config", "policy.json");
  }

  private readPolicy(): PolicyShape {
    const p = this.policyPath();
    if (!existsSync(p)) return {};
    try {
      return JSON.parse(readFileSync(p, "utf8")) as PolicyShape;
    } catch {
      return {};
    }
  }

  async readPolicyRerunMarker(): Promise<string> {
    const m = this.readPolicy().codeReviewAgent?.rerunMarker;
    return typeof m === "string" && m.trim() ? m : DEFAULT_RERUN_MARKER;
  }

  async readPolicyTimeoutMinutes(fallback: number): Promise<number> {
    const t = this.readPolicy().codeReviewAgent?.timeoutMinutes;
    return typeof t === "number" && Number.isFinite(t) && t > 0 ? t : fallback;
  }

  private async runGh(argv: readonly string[]): Promise<{ ok: boolean; stdout: string }> {
    try {
      const r = await this.runner.run({
        argv: ["gh", ...argv],
        cwd: this.cwd(),
        timeoutMs: 15_000,
      });
      return { ok: r.exitCode === 0 && !r.timedOut, stdout: r.stdout };
    } catch {
      return { ok: false, stdout: "" };
    }
  }

  async listPrCommentBodies(prNumber: string): Promise<readonly string[]> {
    const r = await this.runGh([
      "pr",
      "view",
      prNumber,
      "--json",
      "comments",
      "--jq",
      ".comments[].body",
    ]);
    return r.ok && r.stdout.trim() ? [r.stdout] : [];
  }

  async getPrHeadSha(prNumber: string): Promise<string | null> {
    const r = await this.runGh([
      "pr",
      "view",
      prNumber,
      "--json",
      "headRefOid",
      "--jq",
      ".headRefOid",
    ]);
    const sha = r.stdout.trim();
    return r.ok && sha ? sha : null;
  }

  async postPrComment(prNumber: string, headSha: string, body: string): Promise<boolean> {
    const prNum = Number.parseInt(prNumber, 10);
    if (!Number.isFinite(prNum) || prNum <= 0) return false;
    const key = `review-rerun:${prNum}:${headSha}`;
    return withStateLease(this.durability, REVIEW_RERUN_STREAM, async (lease) => {
      const res = await this.writer.commentOnPr(lease.fence, key, prNum, body);
      return res.ok;
    });
  }

  async getRepoNameWithOwner(): Promise<string | null> {
    const r = await this.runGh([
      "repo",
      "view",
      "--json",
      "nameWithOwner",
      "--jq",
      ".nameWithOwner",
    ]);
    const name = r.stdout.trim();
    return r.ok && name ? name : null;
  }

  async listReviewCheckRuns(
    ownerRepo: string,
    headSha: string,
  ): Promise<readonly ReviewCheckRun[]> {
    const r = await this.runGh(["api", `repos/${ownerRepo}/commits/${headSha}/check-runs`]);
    if (!r.ok || !r.stdout.trim()) return [];
    try {
      const parsed = JSON.parse(r.stdout) as { check_runs?: ReviewCheckRun[] };
      return Array.isArray(parsed.check_runs) ? parsed.check_runs : [];
    } catch {
      return [];
    }
  }

  async recordRerunEvent(prNumber: string, shortSha: string, reviewAgent: string): Promise<void> {
    await withStateLease(this.durability, REVIEW_RERUN_STREAM, async (lease) => {
      await this.durability.journal.append(REVIEW_RERUN_STREAM, lease.fence, {
        type: "review.rerun_requested",
        at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        data: { pr: prNumber, head_sha: shortSha, agent: reviewAgent },
      });
    });
  }

  nowEpochSec(): number {
    return Math.floor(Date.now() / 1000);
  }

  sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
