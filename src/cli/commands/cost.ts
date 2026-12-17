import {
  DEFAULT_MODEL_PRICING,
  parseCostArgs,
  renderCostHelp,
  runCost,
} from "../../contexts/intelligence";
import type { Command } from "../command";

const usage = renderCostHelp(DEFAULT_MODEL_PRICING).trimEnd();

export const costCommand: Command = {
  name: "cost",
  aliases: [],
  summary: "Token usage, daily budget enforcement, cost efficiency, and model pricing",
  usage,
  async run(args, ctx): Promise<number> {
    const parsed = parseCostArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      ctx.io.out(usage);
      return 1;
    }
    if (parsed.value.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const res = await runCost(args, ctx.cost());
    if (res.stdout) ctx.io.out(res.stdout.replace(/\n$/, ""));
    if (res.stderr) ctx.io.err(res.stderr.replace(/\n$/, ""));
    return res.exitCode;
  },
};
