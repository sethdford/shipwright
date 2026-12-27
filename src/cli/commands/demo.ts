/** Thin CLI command for `shipwright demo`. */
import { runDemo } from "../../contexts/platform";
import type { Command } from "../command";

export const demoCommand: Command = {
  name: "demo",
  aliases: [],
  summary: "Twelve live checks of Shipwright itself, without an API key",
  usage: "shipwright demo [--json] [--help]",
  run(args, ctx) {
    return runDemo(args, ctx.workspace(), ctx.io);
  },
};
