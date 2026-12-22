/** Thin CLI command for `shipwright stream`. */
import { runStream } from "../../contexts/observability";
import type { Command } from "../command";

export const streamCommand: Command = {
  name: "stream",
  aliases: [],
  summary: "Stream, list, configure, and replay live agent terminal output",
  usage: "shipwright stream <start|collect|stop|list|watch|replay|config|help> [args]",
  run(args, ctx) {
    return runStream(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    });
  },
};
