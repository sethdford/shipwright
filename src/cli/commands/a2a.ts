import { type A2ATaskPorts, runA2A, runA2ATask } from "../../contexts/integrations";
import {
  checkIntake,
  loadDaemonConfig,
  wakeDaemon,
  withDaemonLease,
} from "../../contexts/orchestration";
import { RUN_BUDGET_USD } from "../../contexts/planning";
import { ok } from "../../shared/kernel/result";
import { summarizeRuns } from "../../shared/kernel/run-summary";
import type { Command, CommandContext } from "../command";

/** Another agent's task is an issue with the daemon's own label, so the daemon builds it. */
function taskPorts(ctx: CommandContext): A2ATaskPorts {
  const daemon = ctx.daemon();
  return {
    journal: daemon.durability.journal,
    now: daemon.now,
    runLimitUsd: RUN_BUDGET_USD,
    lease: (stream, act) => withDaemonLease(daemon, stream, `a2a-${crypto.randomUUID()}`, act),
    watchLabel: async () => {
      const loaded = await loadDaemonConfig(daemon);
      return loaded.ok ? ok(loaded.value.config.watchLabel) : loaded;
    },
    openIssues: () => daemon.safety.issues.open(),
    duplicateOf: async (title) => {
      const gate = await checkIntake(daemon.safety, title);
      return gate.ok ? ok(gate.value.duplicateOf) : gate;
    },
    writer: daemon.githubWriter,
    runs: async () => summarizeRuns(await ctx.workspace().runEvents()),
    wake: (issue) => wakeDaemon(daemon, { type: "a2a.received", data: { issue } }),
  };
}

export const a2aCommand: Command = {
  name: "a2a",
  aliases: [],
  summary: "Hand a task to another agent over A2A v1.0, or take one on",
  usage: "shipwright a2a <discover|send|stream|get|cancel|task> [options]",
  needs: {
    task: ["--id"],
  },
  run(args, ctx) {
    if (args[0] === "task" && !args.includes("--help"))
      return runA2ATask(args.slice(1), () => taskPorts(ctx), ctx.io);
    return runA2A(args, ctx.a2a(), ctx.io);
  },
};
