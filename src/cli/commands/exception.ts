/** Thin CLI command for `shipwright exception` (v7.0 Pillar 3). */
import { runReviewByException } from "../../contexts/governance";
import type { Command } from "../command";

export const exceptionCommand: Command = {
  name: "exception",
  aliases: [],
  summary: "Classify changes for zero-human-review eligibility vs human exception review (v7.0)",
  usage: "shipwright exception check [--files a.ts,b.ts | --base main] [--json]",
  run(args, ctx) {
    return runReviewByException(args, ctx.workspace(), ctx.io);
  },
};
