import { runMergeTrain } from "../../contexts/delivery";
import type { Command } from "../command";

export const mergeTrainCommand: Command = {
  name: "merge-train",
  aliases: [],
  summary: "Speculative semantic merge queue & Merkle agent-transcript provenance verifier",
  usage: "shipwright merge-train <plan|verify-merkle> [--input PATH] [--leaf N] [--json]",
  run(args, ctx) {
    return runMergeTrain(args, ctx.workspace(), ctx.io);
  },
};
