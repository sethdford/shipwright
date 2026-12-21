import { runGuard } from "../../contexts/governance";
import type { Command } from "../command";

export const guardCommand: Command = {
  name: "guard",
  aliases: [],
  summary:
    "RefineAct action verifier, Purpose-Compiled IFC non-interference & pre-flight Assurance Envelopes (v12.0)",
  usage:
    "shipwright guard <check|simulate|bft|synthesize|ifc|envelope|policy|help> [--demo] [--json]",
  run(args, ctx) {
    return runGuard(args, ctx.files(), ctx.io, ctx.workspace());
  },
};
