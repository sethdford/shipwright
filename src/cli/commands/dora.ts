import { parseDoraArgs, runDora } from "../../contexts/observability";
import type { Command } from "../command";

const usage = `shipwright dora — DORA Metrics Dashboard & Engineering Intelligence

USAGE
  shipwright dora <subcommand> [options]

SUBCOMMANDS
  show              Display DORA dashboard (5 core metrics incl. Rework Rate)
  dx                Developer Experience metrics (FTP, iterations, cost)
  ai                AI performance metrics (cache, predictions, routing savings)
  trends [days]     Trend analysis over time (default: 7 days)
  compare [c] [p]   Compare current vs previous period (default: 7 vs 7 days)
  export            Export all metrics as JSON
  help              Show this help message

EXAMPLES
  shipwright dora show              # Display DORA dashboard
  shipwright dora trends 30         # Show 30-day trends
  shipwright dora compare 7 14      # Compare last 7 days vs previous 14
  shipwright dora export | jq .     # Export metrics as JSON

DORA BANDS (per DORA standards)
  Elite   — Highest performance tier
  High    — Above average
  Medium  — Average performance
  Low     — Below average

METRICS REFERENCE
  Deploy Frequency    — Deployments per week (higher is better)
  Lead Time           — Hours from commit to production (lower is better)
  Change Failure Rate — % of deployments requiring hotfix (lower is better)
  MTTR                — Hours to restore after failure (lower is better)
  Rework Rate         — % of runs requiring self-heal rework (lower is better)`;

export const doraCommand: Command = {
  name: "dora",
  aliases: [],
  summary: "DORA metrics dashboard, DX metrics, AI intelligence, trends, comparison, and export",
  usage,
  async run(args, ctx) {
    const parsed = parseDoraArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      ctx.io.out("");
      ctx.io.out(usage);
      return 1;
    }
    if (parsed.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    ctx.io.out(await runDora(ctx.observability().dora, parsed.request));
    return 0;
  },
};
