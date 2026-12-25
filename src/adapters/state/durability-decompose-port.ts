/** F5-compliant Durability-backed adapter for `shipwright decompose`. */

import { readFileSync } from "node:fs";
import type { DecomposePort } from "../../contexts/planning";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, AgentRunner, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { gateUntrustedInput } from "../agent/untrusted";
import { commandAgent } from "../delivery/command-agent";
import { GhIssueTracker } from "../github/gh-issue-tracker";
import { runOrFail } from "../process/run-or-fail";
import { withStateLease } from "./state-lease";
import { saveSubtaskPlan } from "./subtask-plan";

const DECOMPOSE_EVENTS_RUN = "planning:decompose:events";
const DECOMPOSE_SCHEDULES_RUN = "planning:decompose:schedules";

export class DurabilityDecomposePort implements DecomposePort {
  constructor(
    private readonly durability: Durability,
    private readonly runner: ProcessRunner,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  get agent(): AgentRunner {
    return commandAgent(this.env, this.runner, this.durability, "decompose");
  }

  isOffline(): boolean {
    const v = this.env.NO_GITHUB;
    return v === "1" || v === "true";
  }

  async readFile(path: string): Promise<Result<string, AdapterError>> {
    try {
      return ok(readFileSync(path, "utf8"));
    } catch {
      return err({ kind: "not_found", message: `File not found: ${path}` });
    }
  }

  async readIssue(issueNumber: number) {
    const issue = await new GhIssueTracker(this.runner).getIssue(issueNumber);
    if (!issue.ok) {
      const message = `Could not fetch issue #${issueNumber}: ${issue.error.message}`;
      return err({ kind: issue.error.kind, message });
    }
    const { title, body, labels } = issue.value;
    const gate = gateUntrustedInput([title, body], labels);
    if (!gate.allowed) return err({ kind: "failed" as const, message: gate.reason ?? "refused" });
    return ok({ title, body });
  }

  async repoFiles(folder = process.cwd()): Promise<readonly string[]> {
    const res = await runOrFail(this.runner, {
      argv: ["git", "ls-files"],
      cwd: folder,
      timeoutMs: 15_000,
    });
    return res.exitCode === 0 ? res.stdout.split("\n").filter(Boolean) : [];
  }

  savePlan(plan: Parameters<DecomposePort["savePlan"]>[0]) {
    return saveSubtaskPlan(this.durability, this.runner, process.cwd(), plan);
  }

  async saveSchedule(
    issue: string,
    waves: {
      readonly total_tasks: number;
      readonly max_wave: number;
      readonly waves: readonly unknown[];
    },
  ): Promise<Result<string, AdapterError>> {
    const ref = `durability://${DECOMPOSE_SCHEDULES_RUN}/${issue}`;
    return withStateLease(this.durability, DECOMPOSE_SCHEDULES_RUN, async (fence) => {
      const res = await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type: "decompose.schedule",
        data: { issue, ...waves },
      });
      return res.ok ? ok(ref) : err(durabilityFailure(res.error));
    });
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, DECOMPOSE_EVENTS_RUN, async (fence) => {
      const res = await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type,
        data,
      });
      return res.ok ? ok(undefined) : err(durabilityFailure(res.error));
    }).catch(() => {});
  }
}
