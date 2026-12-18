/** F5/F10-compliant GitHub Checks API adapter using GhGithubWriter and Durability RunJournal. */
import {
  type CheckRunSummary,
  type ChecksPort,
  isNoGithubEnv,
  parseCheckRunId,
  parseCheckRunsResponse,
  parseGithubRepoUrl,
  type RepoSlug,
} from "../../contexts/integrations";
import { type Durability, idempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { withStateLease } from "../state/state-lease";
import type { GhGithubWriter } from "./gh-github-writer";

const CHECKS_RUN_ID = "integrations:checks:state";
const STAGE_IDS_KIND = "checks.stage_run_ids";

export class GhChecksPort implements ChecksPort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly writer: GhGithubWriter,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  isNoGithub(): boolean {
    return isNoGithubEnv(this.env);
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async detectRepo(): Promise<RepoSlug | null> {
    const repoDir = this.env.REPO_DIR || this.cwd();
    const res = await this.runner.run({
      argv: ["git", "-C", repoDir, "remote", "get-url", "origin"],
      timeoutMs: 5_000,
    });
    if (res.exitCode !== 0) return null;
    return parseGithubRepoUrl(res.stdout);
  }

  async checkAvailable(owner: string, repo: string): Promise<boolean> {
    if (this.isNoGithub()) return false;
    const res = await this.runner.run({
      argv: ["gh", "api", `repos/${owner}/${repo}/commits/HEAD/check-runs?per_page=1`, "--silent"],
      timeoutMs: 10_000,
    });
    return res.exitCode === 0 && !res.timedOut;
  }

  async createCheckRun(
    owner: string,
    repo: string,
    payload: Record<string, unknown>,
    idempotencyHint: string,
  ): Promise<Result<string, AdapterError>> {
    return withStateLease(this.durability, `checks:create:${owner}/${repo}`, async (fence) => {
      const key = idempotencyKey("checks-create", owner, repo, idempotencyHint, String(Date.now()));
      const res = await this.writer.runFencedGh(
        fence,
        key,
        ["api", `repos/${owner}/${repo}/check-runs`, "--method", "POST", "--input", "-"],
        JSON.stringify(payload),
      );
      if (!res.ok) return res;
      const runId = parseCheckRunId(res.value);
      return runId
        ? ok(runId)
        : err({ kind: "failed", message: "Check run created but no ID returned" });
    });
  }

  async updateCheckRun(
    owner: string,
    repo: string,
    runId: string,
    payload: Record<string, unknown>,
    idempotencyHint: string,
  ): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, `checks:update:${runId}`, async (fence) => {
      const key = idempotencyKey(
        "checks-update",
        owner,
        repo,
        runId,
        idempotencyHint,
        String(Date.now()),
      );
      const res = await this.writer.runFencedGh(
        fence,
        key,
        [
          "api",
          `repos/${owner}/${repo}/check-runs/${runId}`,
          "--method",
          "PATCH",
          "--input",
          "-",
          "--silent",
        ],
        JSON.stringify(payload),
      );
      return res.ok ? ok(undefined) : res;
    });
  }

  async listCheckRuns(
    owner: string,
    repo: string,
    headSha: string,
  ): Promise<Result<readonly CheckRunSummary[], AdapterError>> {
    const res = await this.runner.run({
      argv: ["gh", "api", `repos/${owner}/${repo}/commits/${headSha}/check-runs`],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0 || res.timedOut) {
      return err({ kind: "failed", message: res.stderr.trim() || "gh api check-runs failed" });
    }
    return ok(parseCheckRunsResponse(res.stdout));
  }

  async saveStageRunIds(mapping: Readonly<Record<string, string>>): Promise<void> {
    await withStateLease(this.durability, CHECKS_RUN_ID, async (fence) => {
      await this.durability.journal.append(fence, {
        at: this.nowIso(),
        type: STAGE_IDS_KIND,
        data: { mapping },
      });
      return ok(undefined);
    }).catch(() => {});
  }

  async loadStageRunIds(): Promise<Record<string, string>> {
    const res = await this.durability.journal.read(CHECKS_RUN_ID);
    if (!res.ok) return {};
    const entries = res.value;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry?.type === STAGE_IDS_KIND && entry.data && typeof entry.data === "object") {
        const mapping = (entry.data as { mapping?: unknown }).mapping;
        if (mapping && typeof mapping === "object") {
          return { ...(mapping as Record<string, string>) };
        }
      }
    }
    return {};
  }

  async emitEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, CHECKS_RUN_ID, async (fence) => {
      await this.durability.journal.append(fence, {
        at: this.nowIso(),
        type,
        data,
      });
      return ok(undefined);
    }).catch(() => {});
  }
}
