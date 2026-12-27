/** The open issues on GitHub, and the journal, as `shipwright strategic` uses them. */

import type { BacklogIssue, BacklogPort } from "../../contexts/planning";
import type { Durability, DurabilityError } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { type Err, err, ok, type Result } from "../../shared/kernel/result";
import { commandAgent } from "../delivery/command-agent";
import { withStateLease } from "../state/state-lease";

const BACKLOG_EVENTS_RUN = "planning:triage:events";

function parseLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === "string" ? item : (item as { name?: string })?.name))
    .filter((v): v is string => typeof v === "string" && v.length > 0);
}

function kindFor(appended: Err<DurabilityError>) {
  if (appended.error.kind === "transient") return "transient";
  return "failed";
}

export class GhBacklogPort implements BacklogPort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  get agent(): Pick<AgentRunner, "decide"> {
    return commandAgent(this.env, this.runner, this.durability, "triage");
  }

  async listOpenIssues(limit: number): Promise<Result<readonly BacklogIssue[], AdapterError>> {
    const argv = [
      "gh",
      "issue",
      "list",
      "--state",
      "open",
      "--json",
      "number,title,body,labels",
      "--limit",
      String(limit),
    ];
    const res = await this.runner.run({ argv, timeoutMs: 20_000 });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "gh issue list failed" });
    }
    try {
      const parsed = JSON.parse(res.stdout || "[]") as Array<Record<string, unknown>>;
      const items = parsed.map((o) => ({
        number: String(o.number ?? ""),
        title: typeof o.title === "string" ? o.title : "",
        body: typeof o.body === "string" ? o.body : "",
        labels: parseLabels(o.labels),
      }));
      return ok(items);
    } catch {
      return err({ kind: "failed", message: "Invalid JSON from gh issue list" });
    }
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, BACKLOG_EVENTS_RUN, async (fence) => {
      const appended = await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type,
        data,
      });
      return appended.ok
        ? ok(undefined)
        : err({
            kind: kindFor(appended),
            message: appended.error.message,
          });
    }).catch(() => {});
  }
}
