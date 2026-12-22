/** Thin CLI command for `shipwright trace`. */
import { runTrace, runTraceBlameCommand } from "../../contexts/observability";
import type { Command } from "../command";

export const traceCommand: Command = {
  name: "trace",
  aliases: [],
  summary: "End-to-end traceability & counterfactual multi-agent credit assignment (v9.0)",
  usage: "shipwright trace <show|list|search|export|blame|help> [args]",
  moreFlags: ["--demo", "--file <path>", "--json"],
  async run(args, ctx) {
    if (args[0] === "blame") return runTraceBlameCommand(args.slice(1), ctx.workspace(), ctx.io);
    const store = ctx.observability().trace;
    if (!store) {
      ctx.io.err("trace store not configured\n");
      return 1;
    }
    return runTrace(args, store, {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
