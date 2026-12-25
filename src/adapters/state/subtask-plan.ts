/** The subtasks that `shipwright decompose` keeps for an issue, and the pipeline's way to them. */

import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { runOrFail } from "../process/run-or-fail";
import { withStateLease } from "./state-lease";

const runOf = (issue: number | string): string => `planning:decompose:plan:${issue}`;

/** One database serves many repositories, and each of them has an issue 1. */
async function repositoryOf(runner: ProcessRunner, cwd: string): Promise<string> {
  for (const args of [
    ["remote", "get-url", "origin"],
    ["rev-parse", "--show-toplevel"],
  ]) {
    const res = await runOrFail(runner, { argv: ["git", ...args], cwd, timeoutMs: 15_000 });
    if (res.exitCode === 0 && res.stdout.trim()) return res.stdout.trim();
  }
  return cwd;
}

export async function saveSubtaskPlan(
  durability: Durability,
  runner: ProcessRunner,
  cwd: string,
  plan: { readonly issue_number: number; readonly subtasks: readonly unknown[] },
): Promise<Result<void, AdapterError>> {
  const repository = await repositoryOf(runner, cwd);
  const runId = runOf(plan.issue_number);
  return withStateLease(durability, runId, async (fence) => {
    const res = await durability.journal.append(fence, {
      at: new Date().toISOString(),
      type: "decompose.plan",
      data: { repository, subtasks: plan.subtasks },
    });
    return res.ok ? ok(undefined) : err(durabilityFailure(res.error));
  });
}

export interface SavedSubtask {
  readonly title?: unknown;
  readonly description?: unknown;
  readonly acceptance_criteria?: unknown;
  /** Positions of other subtasks in the same list, from 0. */
  readonly depends_on?: unknown;
}

function render(t: SavedSubtask, index: number): string {
  const criteria = Array.isArray(t.acceptance_criteria) ? t.acceptance_criteria : [];
  const checks = criteria.map((c) => `   - ${String(c)}`);
  return [`${index + 1}. ${String(t.title)}: ${String(t.description ?? "")}`, ...checks].join("\n");
}

/** The latest subtasks that were kept for this repository's issue. */
export async function keptSubtasks(
  durability: Durability,
  runner: ProcessRunner,
  cwd: string,
  issue: string,
): Promise<readonly SavedSubtask[]> {
  if (!issue) return [];
  const entries = await durability.journal.read(runOf(issue));
  if (!entries.ok || entries.value.length === 0) return [];
  const repository = await repositoryOf(runner, cwd);
  const latest = entries.value.filter((e) => e.data.repository === repository).at(-1);
  const subtasks = latest?.data.subtasks;
  return Array.isArray(subtasks) ? subtasks : [];
}

/** The same subtasks as Markdown for the engineer's plan, or "" without any. */
export async function loadSubtaskPlan(...of: Parameters<typeof keptSubtasks>): Promise<string> {
  const subtasks = await keptSubtasks(...of);
  if (subtasks.length === 0) return "";
  return `## Subtasks from an earlier look at this issue\n${subtasks.map(render).join("\n")}`;
}
