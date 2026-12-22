/** Run history + git/gh read-only adapter for `shipwright trace`. */
import type { TraceIssueMeta, TracePrMeta, TraceStore } from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import type { RunEvent } from "../../shared/kernel/run-history";
import type { RunHistoryReader } from "../state/run-history-reader";

export class FsTraceStore implements TraceStore {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly history: RunHistoryReader,
    private readonly env?: Readonly<Record<string, string | undefined>>,
  ) {}

  private procEnv(): Record<string, string> | undefined {
    if (!this.env) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  async hasEventsFile(): Promise<boolean> {
    return this.history.exists();
  }

  async readEvents(): Promise<readonly RunEvent[]> {
    return this.history.events();
  }

  async fetchIssue(issueNumber: string): Promise<TraceIssueMeta> {
    try {
      const res = await this.runner.run({
        argv: ["gh", "issue", "view", issueNumber, "--json", "title,state,url,createdAt,closedAt"],
        env: this.procEnv(),
      });
      if (res.exitCode === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout) as Partial<TraceIssueMeta>;
        return {
          number: issueNumber,
          title: parsed.title ?? `Issue #${issueNumber}`,
          state: parsed.state ?? "UNKNOWN",
          url: parsed.url,
          createdAt: parsed.createdAt,
          closedAt: parsed.closedAt,
        };
      }
    } catch {
      // fall back when gh unavailable
    }
    return { number: issueNumber, title: `Issue #${issueNumber}`, state: "UNKNOWN" };
  }

  async fetchPullRequests(issueNumber: string): Promise<readonly TracePrMeta[]> {
    try {
      const res = await this.runner.run({
        argv: [
          ...["gh", "pr", "list", "--state", "all", "--search", issueNumber],
          ...["--json", "number,title,state,url"],
        ],
        env: this.procEnv(),
      });
      if (res.exitCode === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout);
        return Array.isArray(parsed) ? (parsed as TracePrMeta[]) : [];
      }
    } catch {
      // fall back
    }
    return [];
  }

  async findCommitsForIssue(issueNumber: string): Promise<readonly string[]> {
    try {
      const res = await this.runner.run({
        argv: ["git", "log", "--oneline", `--grep=#${issueNumber}`, "-n", "10"],
        env: this.procEnv(),
      });
      if (res.exitCode === 0) {
        return res.stdout
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
      }
    } catch {
      // ignore
    }
    return [];
  }

  async findCommitDetails(sha: string): Promise<string | null> {
    try {
      const res = await this.runner.run({
        argv: ["git", "log", "-n", "1", "--oneline", sha],
        env: this.procEnv(),
      });
      if (res.exitCode === 0 && res.stdout.trim()) return res.stdout.trim();
    } catch {
      // ignore
    }
    return null;
  }
}
