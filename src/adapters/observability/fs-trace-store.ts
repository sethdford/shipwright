/** Filesystem + git/gh read-only adapter for `shipwright trace`. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  TraceEventRecord,
  TraceIssueMeta,
  TracePrMeta,
  TraceStore,
} from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";

export class FsTraceStore implements TraceStore {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly home: string,
    private readonly env?: Readonly<Record<string, string | undefined>>,
  ) {}

  private eventsPath(): string {
    return join(this.home, ".shipwright", "events.jsonl");
  }

  private procEnv(): Record<string, string> | undefined {
    if (!this.env) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  async hasEventsFile(): Promise<boolean> {
    return existsSync(this.eventsPath());
  }

  async readEvents(): Promise<readonly TraceEventRecord[]> {
    const path = this.eventsPath();
    if (!existsSync(path)) return [];
    const out: TraceEventRecord[] = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const s = line.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s) as TraceEventRecord);
      } catch {
        // skip malformed line
      }
    }
    return out;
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
        argv: ["gh", "pr", "list", "--search", issueNumber, "--json", "number,title,state,url"],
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
