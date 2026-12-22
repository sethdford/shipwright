import { runRecruit } from "../../contexts/teams";
import type { Command } from "../command";

export const recruitCommand: Command = {
  name: "recruit",
  aliases: [],
  summary: "Agent role catalog, matching, team composition, and performance profiles",
  usage:
    "shipwright recruit <roles|match|team|profiles|stats|evaluate|promote|onboard|create-role|record-outcome|help> [args]",
  needs: {
    match: ["<task>"],
    route: ["<task>"],
    team: ["<task>"],
    evaluate: ["<agent>"],
    promote: ["<agent>"],
    onboard: ["<role>"],
    "create-role": ["<id>"],
    "record-outcome": ["<agent>", "<role>", "<success|failure>"],
  },
  notBuilt: {
    evolve: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    specializations: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    reflect: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    invent: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    mind: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    decompose: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    "self-tune": "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    audit: "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
    "ingest-pipeline": "Use `recruit match`, `team`, `profiles` or `record-outcome`.",
  },
  run(args, ctx) {
    return runRecruit(args, ctx.workspace(), ctx.io);
  },
};
