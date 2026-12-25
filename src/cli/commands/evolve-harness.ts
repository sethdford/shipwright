/** Thin CLI command for `shipwright evolve-harness`. */

import { runEvolveHarness, runOuroborosCli } from "../../contexts/learning";
import { auditTestSuiteSource } from "../../contexts/quality";
import { sha256Hex } from "../../shared/kernel/sha256";
import type { Command } from "../command";

export const evolveHarnessCommand: Command = {
  name: "evolve-harness",
  aliases: [],
  summary:
    "GEPA-style Reflective Pareto harness evolution, Ouroboros bounded self-evolution, and Temporal Code-Failure Graph (v12.0)",
  usage:
    "shipwright evolve-harness [ouroboros --ledger <path> --verifier-files <csv> --ratchet-file <json> --kernel-lock <json> --out <plan.json>|--demo] [--events <path>] [--baseline <v>] [--candidate <v>] [--require-promotion] [--json]",
  moreFlags: ["--weak-verifier", "--ratchet-accept", "--min-occurrences <n>"],
  subcommands: ["ouroboros", "mgm", "hybrid"],
  async run(args, ctx) {
    if (args[0] === "ouroboros") {
      return runOuroborosCli(
        args.slice(1),
        {
          out: (line) => ctx.io.out(`${line}\n`),
          err: (line) => ctx.io.err(`${line}\n`),
        },
        {
          ws: ctx.workspace(),
          auditVerifiers: (files) => {
            const r = auditTestSuiteSource(files);
            return {
              sound: r.sound,
              soundnessScore: r.soundnessScore,
              defectCount: r.defects.length,
            };
          },
          sha256Hex,
        },
      );
    }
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
