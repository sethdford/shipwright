/** Thin CLI command for `shipwright demo`. */
import { runDemo } from "../../contexts/platform";
import type { Command } from "../command";

export const demoCommand: Command = {
  name: "demo",
  aliases: [],
  summary:
    "Zero-setup live E2E proof of Shipwright v6.0 (Z3, PatchGuard, RefineAct, BFT, A2A, MCP)",
  usage: "shipwright demo [--json] [--help]",
  run(args, ctx) {
    return runDemo(args, ctx.workspace(), ctx.io);
  },
};
