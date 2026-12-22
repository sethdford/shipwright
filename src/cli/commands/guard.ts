import { runGuard } from "../../contexts/governance";
import type { Command } from "../command";

export const guardCommand: Command = {
  name: "guard",
  aliases: [],
  summary:
    "RefineAct action verifier, Purpose-IFC, Assurance Envelopes & Pre-Execution Honesty Spec Lock (v13.0)",
  usage:
    "shipwright guard <check|simulate|bft|synthesize|ifc|envelope|lock|sandbox|policy|help> [--demo] [--json]",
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
  needs: {
    bft: ["--llm-approve|--llm-reject|--det-pass|--det-fail"],
    ifc: ["--sink|--demo", "--label|--demo"],
    envelope: ["--verifier-score|--demo", "--fail-rate|--demo"],
  },
  run(args, ctx) {
    return runGuard(args, ctx.files(), ctx.io, ctx.workspace());
  },
};
