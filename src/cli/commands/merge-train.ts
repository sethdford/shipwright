import { runMergeTrain, runSemanticCrdtCli } from "../../contexts/delivery";
import type { Command } from "../command";

export const mergeTrainCommand: Command = {
  name: "merge-train",
  aliases: [],
  summary:
    "Speculative semantic merge queue, AST-CRDT workspace conflict oracle & Merkle provenance verifier (v12.0)",
  usage:
    "shipwright merge-train <plan|verify-merkle|crdt> <--input PATH|--demo> [--leaf N] [--json]",
  subcommands: ["plan", "verify-merkle", "crdt", "help"],
  needs: {
    plan: ["--input|--demo"],
    "verify-merkle": ["--input|--demo"],
    crdt: ["--demo"],
  },
  run(args, ctx) {
    if (args[0] === "crdt") return Promise.resolve(runSemanticCrdtCli(args.slice(1), ctx.io));
    return runMergeTrain(args, ctx.workspace(), ctx.io);
  },
};
