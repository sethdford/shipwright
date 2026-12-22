/** Thin CLI command for `shipwright feedback`. */
import { runFeedback } from "../../contexts/learning";
import type { Command } from "../command";

export const feedbackCommand: Command = {
  name: "feedback",
  aliases: [],
  summary: "Production feedback loop: error collection, regression detection, and merge health",
  usage:
    "shipwright feedback <collect|analyze|learn|report|regressions|outcomes|health|help> [args]",
  needs: {
    collect: ["<path>"],
    learn: ["<title>", "<fix>"],
    regressions: ["<file>"],
    outcomes: ["<pr>", "<merge>", "<deploy>", "<regression>"],
  },
  notBuilt: {
    "create-issue": "Run `feedback analyze <file>` and file it with `gh issue create`.",
    "post-merge":
      "Write the monitoring result yourself and pass it to `feedback regressions <file>`.",
    correlate: "Use `git log` and `git blame` on the files that failed.",
  },
  run(args, ctx) {
    return runFeedback(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
