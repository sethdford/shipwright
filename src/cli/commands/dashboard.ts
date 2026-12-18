/** Thin CLI command for `shipwright dashboard`. */
import { runDashboardCli } from "../../contexts/observability";
import type { Command } from "../command";

export const dashboardCommand: Command = {
  name: "dashboard",
  aliases: ["dash"],
  summary: "Launch, build, stop, or inspect the Shipwright live web dashboard",
  usage: "shipwright dashboard <start|stop|status|build|help>",
  run(args, ctx) {
    return runDashboardCli(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
