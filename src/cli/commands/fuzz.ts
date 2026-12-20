/** Thin CLI command for `shipwright fuzz` (v9.0 Pillar 1: SWE-Fuzz). */
import { runFuzzCommand } from "../../contexts/quality";
import type { Command } from "../command";

export const fuzzCommand: Command = {
  name: "fuzz",
  aliases: [],
  summary:
    "Autonomous coverage-guided & differential fuzzer with delta-debugging crash shrinker (v9.0)",
  usage:
    "shipwright fuzz <corpus|self-test> [--kind string|number|json] [--iterations 80] [--json]",
  run(args, ctx) {
    return runFuzzCommand(args, ctx.io, ctx.workspace());
  },
};
