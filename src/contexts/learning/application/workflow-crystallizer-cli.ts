/**
 * F2 Application Handler for `shipwright optimize crystallize`
 * (v11.0 Pillar 2: Neuro-Symbolic Workflow Crystallizer & Advise-Execute-Verify Drift Gate).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compilePlaybookToTypeScript,
  crystallizePlaybooks,
  evaluatePlaybookDrift,
  type RecordedTrajectory,
} from "../domain/workflow-crystallizer";

export interface CrystallizeIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_TRAJECTORIES: readonly RecordedTrajectory[] = [
  {
    runId: "run-101",
    taskKind: "docs-and-lint-sync",
    succeeded: true,
    costUsd: 0.48,
    steps: [
      { tool: "bun", argPattern: "run docs:gen", exitCode: 0 },
      { tool: "bun", argPattern: "run format", exitCode: 0 },
      { tool: "bun", argPattern: "run check:fast", exitCode: 0 },
    ],
  },
  {
    runId: "run-102",
    taskKind: "docs-and-lint-sync",
    succeeded: true,
    costUsd: 0.52,
    steps: [
      { tool: "bun", argPattern: "run docs:gen", exitCode: 0 },
      { tool: "bun", argPattern: "run format", exitCode: 0 },
      { tool: "bun", argPattern: "run check:fast", exitCode: 0 },
    ],
  },
  {
    runId: "run-103",
    taskKind: "docs-and-lint-sync",
    succeeded: true,
    costUsd: 0.5,
    steps: [
      { tool: "bun", argPattern: "run docs:gen", exitCode: 0 },
      { tool: "bun", argPattern: "run format", exitCode: 0 },
      { tool: "bun", argPattern: "run check:fast", exitCode: 0 },
    ],
  },
];

async function loadTrajectories(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CrystallizeIO,
): Promise<readonly RecordedTrajectory[] | null> {
  if (args.includes("--demo")) return DEMO_TRAJECTORIES;
  const idx = args.indexOf("--file");
  const file = idx >= 0 ? args[idx + 1] : undefined;
  if (!file) {
    io.err(
      "Usage: shipwright optimize crystallize (--demo | --file <trajectories.json>) [--emit-ts] [--json]\n",
    );
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Trajectory file not found: ${file}\n`);
    return null;
  }
  return JSON.parse(raw) as RecordedTrajectory[];
}

/** Runs `shipwright optimize crystallize` to compile high-reliability trajectories into 0-token playbooks. */
export async function runCrystallizeCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CrystallizeIO,
): Promise<number> {
  const trajectories = await loadTrajectories(args, ws, io);
  if (!trajectories) return 1;
  const playbooks = crystallizePlaybooks(trajectories);
  const driftChecks = playbooks.map((pb) => ({
    playbookId: pb.id,
    cleanCheck: evaluatePlaybookDrift(pb, {
      taskKind: pb.taskKind,
      satisfiedPreconditions: pb.preconditions,
      recentFailureStreak: 0,
    }),
  }));
  if (args.includes("--emit-ts") && playbooks[0]) {
    io.out(`${compilePlaybookToTypeScript(playbooks[0])}\n`);
    return 0;
  }
  const payload = { schema: 1, trajectoriesScanned: trajectories.length, playbooks, driftChecks };
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(payload, null, 2)}\n`
      : `Crystallized ${playbooks.length} 0-token playbook(s) from ${trajectories.length} trajectory run(s).\n`,
  );
  return 0;
}
