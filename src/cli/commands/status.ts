import {
  collectStatusHuman,
  collectStatusJson,
  parseStatusArgs,
} from "../../contexts/observability";
import type { Command } from "../command";

const usage = `Usage: shipwright status [--json]

Options:
  --json    Output structured JSON instead of formatted text
  --help    Show this help message`;

export const statusCommand: Command = {
  name: "status",
  aliases: [],
  summary: "Show running teams, agent windows, daemon pipelines, and health",
  usage,
  async run(args, ctx) {
    const parsed = parseStatusArgs(args);
    if (!parsed.ok) {
      ctx.io.err(parsed.error);
      return 1;
    }
    if (parsed.mode === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const reader = ctx.observability().status;
    if (parsed.mode === "json") {
      const report = await collectStatusJson(reader, ctx.version);
      ctx.io.out(JSON.stringify(report, null, 2));
      return 0;
    }
    ctx.io.out(await collectStatusHuman(reader));
    return 0;
  },
};
