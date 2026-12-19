/** Thin CLI command for `shipwright evolve-harness`. */
import { runEvolveHarness } from "../../contexts/learning";
import type { Command } from "../command";

export const evolveHarnessCommand: Command = {
  name: "evolve-harness",
  aliases: [],
  summary:
    "GEPA-style Reflective Pareto harness evolution, paired sign-test promotion, and Temporal Code-Failure Graph",
  usage:
    "shipwright evolve-harness [--events <path>] [--baseline <v>] [--candidate <v>] [--require-promotion] [--json]",
  async run(args, ctx) {
    const needsArchive = args.includes("mgm") || args.includes("hybrid");
    return runEvolveHarness(
      args,
      {
        files: ctx.files(),
        ...(needsArchive ? { workspace: ctx.workspace() } : {}),
        readDefaultEvents: () =>
          ctx
            .observability()
            .dora.readEvents()
            .then((evs) => evs as unknown as readonly Record<string, unknown>[]),
      },
      {
        out: (line) => ctx.io.out(`${line}\n`),
        err: (line) => ctx.io.err(`${line}\n`),
      },
    );
  },
};
