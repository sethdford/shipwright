import { runGuard } from "../../contexts/governance";
import type { Command } from "../command";

export const guardCommand: Command = {
  name: "guard",
  aliases: [],
  summary: "RefineAct pre-execution runtime action verifier & temporal safety automaton",
  usage:
    "shipwright guard <check|simulate|policy|help> [--kind write|delete|shell|http|git] [--target PATH] [--trace FILE] [--json]",
  run(args, ctx) {
    return runGuard(args, ctx.files(), ctx.io, ctx.workspace());
  },
};
