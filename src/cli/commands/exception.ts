/** Thin CLI command for `shipwright exception` (v7.0 Pillar 3). */
import { runReviewByException } from "../../contexts/governance";
import type { Command } from "../command";

export const exceptionCommand: Command = {
  name: "exception",
  aliases: [],
  summary:
    "Classify changes for zero-human-review eligibility & compile ProofSquash blueprints (v7.0)",
  usage:
    "shipwright exception <check|blueprint> [--files a.ts,b.ts | --base main] [--blueprint] [--json]",
  run(args, ctx) {
    return runReviewByException(args, ctx.workspace(), ctx.io);
  },
};
