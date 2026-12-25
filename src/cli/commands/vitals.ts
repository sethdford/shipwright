import { parseVitalsArgs, resolveVitalsWeights, runVitals } from "../../contexts/observability";
import type { Command } from "../command";

const usage = `USAGE
  shipwright vitals [options]

OPTIONS
  --issue <N>           The last run of this issue (default: the run of this checkout)
  --state <path>        Pipeline state file (default: .claude/pipeline-state.md)
  --artifacts <path>    Artifacts directory (default: .claude/pipeline-artifacts)
  --json                Output raw JSON instead of dashboard
  --score               Output only the health score (0-100)
  --verdict             Output only the verdict
  --budget              Output only budget trajectory (ok/warn/stop)
  --help                Show this help

SIGNALS
  Read from the run history: every finished stage and every tested round of the build loop.
  Momentum       (35%)  Stage advancement, build rounds, diff growth
  Convergence    (30%)  Whether what failed before works now
  Budget         (20%)  Remaining budget vs burn rate
  Error Maturity (15%)  Unique errors vs total errors`;

export const vitalsCommand: Command = {
  name: "vitals",
  aliases: [],
  summary: "How healthy a pipeline run is, from its stages, build rounds and budget",
  usage,
  async run(args, ctx) {
    const parsed = parseVitalsArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      ctx.io.out(usage);
      return 1;
    }
    if (parsed.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const weights = resolveVitalsWeights(ctx.env);
    const text = await runVitals(ctx.observability().vitals, parsed.request, weights);
    if (text === null) {
      ctx.io.err("✗ vitals: no pipeline run found here, so there is no health to score");
      return 1;
    }
    ctx.io.out(text);
    return 0;
  },
};
