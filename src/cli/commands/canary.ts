/** Thin CLI command for `shipwright canary` (v7.0 Pillar 6). */
import { runCanary } from "../../contexts/delivery";
import type { Command } from "../command";

export const canaryCommand: Command = {
  name: "canary",
  aliases: [],
  summary:
    "Progressive 1%->10%->50%->100% canary controller with SLO rollback & invariant compiler (v7.0)",
  usage: "shipwright canary evaluate --stage <1|10|50|100> --error-pct <n> --p99-ms <n> [--json]",
  run(args, ctx) {
    return runCanary(args, ctx.io, ctx.workspace());
  },
};
