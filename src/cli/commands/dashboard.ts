/** Thin CLI command for `shipwright dashboard`. */
import { runDashboardCli } from "../../contexts/observability";
import type { Command } from "../command";

export const dashboardCommand: Command = {
  name: "dashboard",
  aliases: ["dash"],
  summary: "Launch, build, stop, or inspect the Shipwright live web dashboard",
  usage: "shipwright dashboard <start|stop|status|build|feed|help>",
  run(args, ctx) {
    const io = {
      out: (line: string) => ctx.io.out(`${line}\n`),
      err: (line: string) => ctx.io.err(`${line}\n`),
    };
    return runDashboardCli(args, ctx.workspace(), io, () =>
      ctx.observability().status.readDaemonState(),
    );
  },
};
