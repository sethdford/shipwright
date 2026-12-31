/** CLI command for `shipwright memory`. */
import {
  renderMemoryHelp,
  runExpGraphCommand,
  runMemory,
  runMemoryLessons,
} from "../../contexts/learning";
import type { Command } from "../command";

export const memoryCommand: Command = {
  name: "memory",
  aliases: [],
  summary: "Persistent repo & cross-repo learning, patterns, ExpGraph (v9.0), and stage injection",
  usage: renderMemoryHelp("9.0.0").trimEnd(),
  moreFlags: ["--demo", "--file <path>", "--json"],
  needs: { forget: ["--all"] },
  async run(args, ctx) {
    if (args[0] === "graph") return runExpGraphCommand(args.slice(1), ctx.workspace(), ctx.io);
    const outcome =
      args[0] === "lessons"
        ? await runMemoryLessons(args.slice(1), ctx.memory())
        : await runMemory(args, ctx.memory(), ctx.version);
    if (outcome.stdout) ctx.io.out(outcome.stdout.replace(/\n$/, ""));
    if (outcome.stderr) ctx.io.err(outcome.stderr.replace(/\n$/, ""));
    return outcome.exitCode;
  },
};
