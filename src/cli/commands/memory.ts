/** CLI command for `shipwright memory`. */
import { renderMemoryHelp, runMemory } from "../../contexts/learning";
import type { Command } from "../command";

export const memoryCommand: Command = {
  name: "memory",
  aliases: [],
  summary: "Persistent repo & cross-repo learning, patterns, and stage context injection",
  usage: renderMemoryHelp("5.0.0").trimEnd(),
  async run(args, ctx) {
    const outcome = await runMemory(args, ctx.memory(), ctx.version);
    if (outcome.stdout) ctx.io.out(outcome.stdout.replace(/\n$/, ""));
    if (outcome.stderr) ctx.io.err(outcome.stderr.replace(/\n$/, ""));
    return outcome.exitCode;
  },
};
