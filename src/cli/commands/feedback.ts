/** Thin CLI command for `shipwright feedback`. */
import { runFeedback } from "../../contexts/learning";
import type { Command } from "../command";

export const feedbackCommand: Command = {
  name: "feedback",
  aliases: [],
  summary:
    "Production feedback loop: error collection, post-merge monitoring, regression detection, and merge health",
  usage:
    "shipwright feedback <collect|analyze|learn|report|create-issue|post-merge|regressions|correlate|outcomes|health|help> [args]",
  run(args, ctx) {
    return runFeedback(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
