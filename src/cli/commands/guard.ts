import { runGuard } from "../../contexts/governance";
import type { Command } from "../command";

export const guardCommand: Command = {
  name: "guard",
  aliases: [],
  summary:
    "RefineAct action verifier, Purpose-IFC, Assurance Envelopes & Pre-Execution Honesty Spec Lock (v13.0)",
  usage:
    "shipwright guard <check|simulate|bft|synthesize|ifc|envelope|lock|policy|help> [--demo] [--json]",
  moreFlags: [
    "--paths <list>",
    "--files <n>",
    "--loc <n>",
    "--verifier-score <n>",
    "--fail-rate <n>",
    "--protected",
    "--irreversible",
    "--shrink-demo",
    "--cheat-gain <n>",
    "--detect-prob <n>",
    "--slash <n>",
    "--commit <sha>",
    "--prereg <path>",
    "--results <path>",
    "--hermetic",
    "--exec <cmd>",
    "--self-test",
  ],
  run(args, ctx) {
    return runGuard(args, ctx.files(), ctx.io, ctx.workspace());
  },
};
