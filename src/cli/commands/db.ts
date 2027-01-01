import { runDb } from "../../contexts/platform";
import type { Command } from "../command";

export const dbCommand: Command = {
  name: "db",
  aliases: [],
  summary: "The database that runs write to: what is in it and wrong with it, copies, cleanup",
  usage: "shipwright db <init|migrate|status|query|export|import|cleanup|health|help> [--yes]",
  needs: {
    import: ["<file>"],
  },
  notBuilt: {
    sync: "Set SHIPWRIGHT_DATABASE_URL to share one Postgres database instead.",
  },
  run(args, ctx) {
    return runDb(args, ctx.runDatabase, ctx.io);
  },
};
