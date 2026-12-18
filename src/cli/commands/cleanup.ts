import { runCleanup } from "../../contexts/platform";
import type { Command } from "../command";

export const cleanupCommand: Command = {
  name: "cleanup",
  aliases: [],
  summary: "Clean up orphaned sessions, artifacts, and branches",
  usage: "shipwright cleanup [--force]",
  run(args, ctx) {
    return runCleanup(args, ctx.cleanup(), ctx.io);
  },
};
