/**
 * Shipwright v19.0 (ADR-0073): Thin CLI command for `shipwright moonshots`.
 */
import { runMoonshotsCommand } from "../../contexts/platform";
import type { Command } from "../command";

export const moonshotsCommand: Command = {
  name: "moonshots",
  aliases: ["v19"],
  summary:
    "Run live E2E verification across all 20 v19 Frontier Moonshots (TCB, Formal Eng, Factories, Verticals)",
  usage:
    "shipwright moonshots <verify --file <path> [--issue-text <text>]|demo [--wave 1|2|3|4]> [--json]",
  run(args, ctx) {
    return runMoonshotsCommand(args, ctx.workspace(), ctx.io);
  },
};
