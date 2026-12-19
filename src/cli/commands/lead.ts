import { runLead } from "../../contexts/planning";
import type { Command } from "../command";

export const leadCommand: Command = {
  name: "lead",
  aliases: ["spec-sync"],
  summary: "AI Architect/Product Lead spec DAG planner & bidirectional spec-code drift detector",
  usage:
    "shipwright lead <plan|approve|drift> [--goal TEXT] [--spec PATH] [--out PATH] [--paths a,b] [--json]",
  run(args, ctx) {
    return runLead(args, ctx.workspace(), ctx.io, new Date().toISOString());
  },
};
