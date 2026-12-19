import { runDb } from "../../contexts/platform";
import type { Command } from "../command";

export const dbCommand: Command = {
  name: "db",
  aliases: [],
  summary: "SQLite persistence layer administration — init, migrate, status, query, backup",
  usage: "shipwright db <init|migrate|status|query|export|import|cleanup|health|sync|help>",
  run(args, ctx) {
    return runDb(args, ctx.workspace(), ctx.io);
  },
};
