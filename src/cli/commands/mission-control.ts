/** Thin CLI command for `shipwright mission-control`. */
import { runMissionControl } from "../../contexts/observability";
import type { Command } from "../command";

export const missionControlCommand: Command = {
  name: "mission-control",
  aliases: ["mc"],
  summary: "Unified mission-control overview, alerts, and pipeline pause/resume/skip/retry",
  usage:
    "shipwright mission-control <show|agents|resources|alerts|pause|resume|skip|retry|help> [args]",
  run(args, ctx) {
    return runMissionControl(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
