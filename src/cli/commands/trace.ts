/** Thin CLI command for `shipwright trace`. */
import { runTrace } from "../../contexts/observability";
import type { Command } from "../command";

export const traceCommand: Command = {
  name: "trace",
  aliases: [],
  summary: "End-to-end traceability from issue to commit, PR, pipeline, and deployment",
  usage: "shipwright trace <show|list|search|export|help> [args]",
  async run(args, ctx) {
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
