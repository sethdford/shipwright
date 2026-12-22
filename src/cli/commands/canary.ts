/** Thin CLI command for `shipwright canary` (v7.0 Pillar 6). */
import { runCanary } from "../../contexts/delivery";
import type { Command } from "../command";

export const canaryCommand: Command = {
  name: "canary",
  aliases: [],
  summary:
    "Progressive 1%->100% canary controller & Wasserstein-1 DRO TailCVaR Z3 drift gate (v13.0)",
  usage:
    "shipwright canary <evaluate|dro> [--stage 1|10|50|100 --error-pct N --p99-ms N] [--demo] [--json]",
  moreFlags: ["--min-samples <n>"],
  needs: {
    evaluate: ["--error-pct", "--p99-ms", "--samples"],
    dro: ["--samples|--demo"],
  },
  run(args, ctx) {
    return runCanary(args, ctx.io, ctx.workspace());
  },
};
