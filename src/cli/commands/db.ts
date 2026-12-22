import { runDb } from "../../contexts/platform";
import type { Command } from "../command";

export const dbCommand: Command = {
  name: "db",
  aliases: [],
  summary: "SQLite persistence layer administration — init, migrate, status, query, backup",
  usage: "shipwright db <init|migrate|status|query|export|import|cleanup|health|help>",
  needs: {
    import: ["<file>"],
  },
  notBuilt: {
    sync: "Set SHIPWRIGHT_DATABASE_URL to share one Postgres database instead.",
  },
  run(args, ctx) {
    return runDb(args, ctx.workspace(), ctx.io);
  },
};
