/** Thin CLI command for `shipwright boundary` (v8.0 Pillar 2: PASAC / BAS). */
import { runBoundaryCommand } from "../../contexts/governance";
import type { Command } from "../command";

export const boundaryCommand: Command = {
  name: "boundary",
  aliases: [],
  summary:
    "Verify 5-layer Proactive Boundary Assurance Stack (PASAC / BAS) & signed scope contracts (v8.0)",
  usage:
    "shipwright boundary <verify|safe-exit|scope-check> [--allow-paths src/] [--egress-blocked true|false] [--json]",
  needs: {
    verify: ["--egress-blocked", "--zero-progress", "--probes", "--target"],
    "safe-exit": ["--zero-progress", "--probes"],
    "scope-check": ["--kind", "--target"],
  },
  run(args, ctx) {
    return runBoundaryCommand(args, ctx.env, ctx.io);
  },
};
