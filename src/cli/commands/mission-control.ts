/** Thin CLI command for `shipwright mission-control`. */
import { runMissionControl } from "../../contexts/observability";
import type { Command } from "../command";

export const missionControlCommand: Command = {
  name: "mission-control",
  aliases: ["mc"],
  summary: "Overview of active, queued, completed and failed pipelines",
  usage: "shipwright mission-control <show|help>",
  notBuilt: {
    agents: "Use `shipwright ps`.",
    resources: "Use `shipwright status`.",
    alerts: "Use `shipwright status` or `shipwright logs`.",
    pause: "Use `shipwright pause` to stop new work or `shipwright pipeline abort` to stop a run.",
    resume: "Use `shipwright pipeline resume`, which continues from the last finished stage.",
    skip: "Use `shipwright pipeline resume`, which continues from the last finished stage.",
    retry: "Use `shipwright pipeline resume`, which continues from the last finished stage.",
  },
  run(args, ctx) {
    const sources = {
      runEvents: () => ctx.workspace().runEvents(),
      readDaemonState: () => ctx.observability().status.readDaemonState(),
    };
    return runMissionControl(args, sources, {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
