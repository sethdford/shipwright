import { runFixCommand } from "../../contexts/orchestration";
import type { Command } from "../command";

export const fixCommand: Command = {
  name: "fix",
  aliases: [],
  summary: "Bulk fix across multiple repositories in parallel",
  usage: 'shipwright fix "goal" --repos dir1,dir2 [--pipeline fast] [--dry-run] [--status]',
  async run(args, ctx) {
    return runFixCommand(args, ctx.fix(), ctx.io);
  },
};
