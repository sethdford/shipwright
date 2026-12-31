import { parseVitalsArgs, runVitals } from "../../contexts/observability";
import type { Command } from "../command";

const usage = `USAGE
  shipwright vitals [options]

OPTIONS
  --issue <N>           The last run of this issue (default: the run of this checkout)
  --state <path>        Pipeline state file (default: .claude/pipeline-state.md)
  --artifacts <path>    Artifacts directory (default: .claude/pipeline-artifacts)
  --json                Output raw JSON instead of dashboard
  --score               Output only the score: 0-100, or "unknown" or "ended"
  --verdict             Output only the verdict
  --budget              Output only budget trajectory (ok/warn/stop)
  --help                Show this help

HOW IT JUDGES
  The score is the chance that this run ships. It counts what became of the last 20 runs of this
  repository that had been in the same stage for as long. Below 10 ended runs it is "unknown".
  continue   as likely to ship as usual
  warn       less likely, or slower in this stage than nine in ten runs that shipped
  intervene  less than half as likely as a new run
  abort      and going on costs more time for each run that ships than starting again
  It is advice: nothing stops a run because of it.`;

export const vitalsCommand: Command = {
  name: "vitals",
  aliases: [],
  summary:
    "How likely a pipeline run is to ship, judged by earlier runs that were in the same place",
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
    const text = await runVitals(ctx.observability().vitals, parsed.request);
    if (text === null) {
      ctx.io.err("✗ vitals: no pipeline run found here, so there is no health to score");
      return 1;
    }
    ctx.io.out(text);
    return 0;
  },
};
