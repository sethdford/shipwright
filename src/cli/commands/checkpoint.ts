import { runCheckpoint } from "../../contexts/delivery";
import type { Command } from "../command";

export const checkpointCommand: Command = {
  name: "checkpoint",
  aliases: [],
  summary: "Save and restore mid-stage pipeline checkpoints & Claude resume context",
  usage:
    "shipwright checkpoint <save|restore|list|clear|expire|save-context|restore-context> [options]",
  run(args, ctx) {
    return runCheckpoint(args, ctx.workspace(), ctx.io);
  },
};
