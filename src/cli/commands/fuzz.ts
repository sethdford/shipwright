/** Thin CLI command for `shipwright fuzz`. */
import { runFuzzCommand } from "../../contexts/quality";
import type { Command } from "../command";

export const fuzzCommand: Command = {
  name: "fuzz",
  aliases: [],
  summary: "Find inputs that crash a function, or that an older version of it answers differently",
  usage:
    "shipwright fuzz <run <file> <function>|corpus|self-test> [--against <git ref>] [--kind string|number|json] [--iterations <n>] [--seed <n>] [--timeout <seconds>] [--json]",
  run(args, ctx) {
    return runFuzzCommand(args, ctx.io, () => ({ port: ctx.fuzz(), store: ctx.workspace() }));
  },
};
