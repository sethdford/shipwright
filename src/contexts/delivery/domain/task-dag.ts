/**
 * Pure F1 multi-agent Task DAG planner and wave scheduler.
 * Converts work items + TeamPlan into dependency-ordered parallel waves, enforcing:
 * - acyclic topological ordering (Kahn's algorithm; fails closed on cycles),
 * - disjoint file/prefix ownership inside each parallel wave so workers never collide.
 */

import { byCodeUnit } from "../../../shared/kernel/order";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { trimEndChars } from "../../../shared/kernel/text";
import type { AgentRoleName, TeamPlan } from "./team-planner";

export interface DagTaskNode {
  readonly id: string;
  readonly role: AgentRoleName;
  readonly title: string;
  readonly goal: string;
  readonly dependsOn: readonly string[];
  /** Path prefixes owned exclusively by this worker (e.g., `src/api/`, `tests/`). Empty means read-only. */
  readonly ownedPaths: readonly string[];
  readonly model: string;
  readonly maxBudgetUsd: number;
  readonly readOnly?: boolean;
}

export interface ScheduledTaskDag {
  readonly issueId: string;
  readonly nodes: readonly DagTaskNode[];
  readonly waves: readonly (readonly string[])[];
}

function normalizePrefix(p: string): string {
  return trimEndChars(p.replace(/^\/+/, ""), "/");
}

/** True if two path prefixes overlap (identical or one is a parent directory of the other). */
export function pathsOverlap(a: string, b: string): boolean {
  const na = normalizePrefix(a);
  const nb = normalizePrefix(b);
  if (!na || !nb) return false;
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

function nodesOverlap(a: DagTaskNode, b: DagTaskNode): boolean {
  if (a.readOnly || b.readOnly) return false;
  for (const pa of a.ownedPaths) {
    for (const pb of b.ownedPaths) {
      if (pathsOverlap(pa, pb)) return true;
    }
  }
  return false;
}

function partitionDisjointBatch(ready: readonly DagTaskNode[]): {
  readonly chosen: readonly DagTaskNode[];
  readonly deferred: readonly DagTaskNode[];
} {
  const chosen: DagTaskNode[] = [];
  const deferred: DagTaskNode[] = [];
  for (const node of ready) {
    if (chosen.some((existing) => nodesOverlap(existing, node))) {
      deferred.push(node);
    } else {
      chosen.push(node);
    }
  }
  return { chosen, deferred };
}

function validateDagNodes(nodes: readonly DagTaskNode[]): Result<Map<string, DagTaskNode>, string> {
  if (nodes.length === 0) return err("task DAG must contain at least one node");
  const byId = new Map<string, DagTaskNode>();
  for (const n of nodes) {
    if (!n.id.trim()) return err("task DAG node id must not be empty");
    if (byId.has(n.id)) return err(`duplicate task DAG node id: ${n.id}`);
    byId.set(n.id, n);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (!byId.has(dep)) return err(`node "${n.id}" depends on unknown node "${dep}"`);
      if (dep === n.id) return err(`node "${n.id}" cannot depend on itself`);
    }
  }
  return ok(byId);
}

/** Validates DAG integrity and schedules nodes into collision-free parallel waves. */
export function scheduleTaskDag(
  issueId: string,
  nodes: readonly DagTaskNode[],
): Result<ScheduledTaskDag, string> {
  const valid = validateDagNodes(nodes);
  if (!valid.ok) return valid;

  const completed = new Set<string>();
  const remaining = new Map(valid.value);
  const waves: string[][] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((n) => n.dependsOn.every((dep) => completed.has(dep)))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (ready.length === 0) {
      return err(
        `cycle detected in task DAG involving: ${[...remaining.keys()].sort(byCodeUnit).join(", ")}`,
      );
    }
    const waveIds = partitionDisjointBatch(ready).chosen.map((n) => n.id);
    waves.push(waveIds);
    for (const id of waveIds) {
      completed.add(id);
      remaining.delete(id);
    }
  }
  return ok({ issueId, nodes, waves });
}

function groupSubtrees(paths: readonly string[]): readonly string[] {
  const roots = new Set<string>();
  for (const raw of paths) {
    const clean = normalizePrefix(raw);
    if (!clean) continue;
    const parts = clean.split("/");
    const prefix = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : (parts[0] as string);
    roots.add(prefix);
  }
  return [...roots].sort(byCodeUnit);
}

function buildBuilderNodes(
  issueTitle: string,
  subtrees: readonly string[],
  model: string,
  budgetUsd: number,
): DagTaskNode[] {
  if (subtrees.length < 2) {
    return [
      {
        id: "build-1",
        role: "builder",
        title: `Implement ${issueTitle}`,
        goal: `Address "${issueTitle}"`,
        dependsOn: [],
        ownedPaths: subtrees.length === 1 ? [subtrees[0] as string] : ["src"],
        model,
        maxBudgetUsd: Math.max(0.5, Number((budgetUsd * 0.6).toFixed(2))),
      },
    ];
  }
  const perWorkerBudget = Number(((budgetUsd * 0.55) / subtrees.length).toFixed(2));
  return subtrees.map((prefix, idx) => ({
    id: `build-${idx + 1}`,
    role: "builder" as const,
    title: `Implement changes under ${prefix}`,
    goal: `Address "${issueTitle}" strictly within ${prefix}`,
    dependsOn: [],
    ownedPaths: [prefix],
    model,
    maxBudgetUsd: Math.max(0.25, perWorkerBudget),
  }));
}

function buildSpecialistNodes(
  issueTitle: string,
  teamPlan: TeamPlan,
  buildIds: readonly string[],
): DagTaskNode[] {
  const out: DagTaskNode[] = [];
  const testRole = teamPlan.roles.find((r) => r.role === "test-specialist");
  if (testRole) {
    out.push({
      id: "tests-1",
      role: "test-specialist",
      title: "Author regression and edge-case tests",
      goal: `Write unit and integration tests for "${issueTitle}"`,
      dependsOn: buildIds,
      ownedPaths: ["tests", "src/testing"],
      model: testRole.model,
      maxBudgetUsd: Math.max(0.25, Number((teamPlan.budgetUsd * 0.2).toFixed(2))),
    });
  }
  const secRole = teamPlan.roles.find((r) => r.role === "security-specialist");
  if (secRole) {
    out.push({
      id: "security-audit",
      role: "security-specialist",
      title: "Security & invariant audit",
      goal: `Audit changes for "${issueTitle}" against F9/F10 and injection boundaries`,
      dependsOn: buildIds,
      ownedPaths: [],
      model: secRole.model,
      maxBudgetUsd: Math.max(0.2, Number((teamPlan.budgetUsd * 0.15).toFixed(2))),
      readOnly: true,
    });
  }
  return out;
}

/** Synthesizes a parallel multi-agent DAG directly from a `TeamPlan` and impacted module paths. */
export function buildDagFromTeamPlan(
  issueId: string,
  issueTitle: string,
  teamPlan: TeamPlan,
  impactedPaths: readonly string[],
): Result<ScheduledTaskDag, string> {
  const builderRole = teamPlan.roles.find((r) => r.role === "builder") ?? teamPlan.roles[0];
  const model = builderRole?.model ?? "sonnet";
  const builders = buildBuilderNodes(
    issueTitle,
    groupSubtrees(impactedPaths),
    model,
    teamPlan.budgetUsd,
  );
  const specialists = buildSpecialistNodes(
    issueTitle,
    teamPlan,
    builders.map((b) => b.id),
  );
  return scheduleTaskDag(issueId, [...builders, ...specialists]);
}
