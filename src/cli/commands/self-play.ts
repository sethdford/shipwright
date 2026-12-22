import { runSelfPlay } from "../../contexts/learning";
import type { Command } from "../command";

export const selfPlayCommand: Command = {
  name: "self-play",
  aliases: [],
  summary:
    "SAGE 4-agent adversarial self-play (Challenger/Planner/Solver/Critic) & curriculum drift guard",
  usage:
    "shipwright self-play <run|curriculum|help> [--domain delivery|quality|governance|security] [--difficulty 1..10] [--rounds N] [--json]",
  needs: {
    curriculum: ["--pass-rate"],
  },
  run(args, ctx) {
    return runSelfPlay(
      args,
      {
        evaluate: ctx.selfPlayEvaluator(),
        workspace: ctx.workspace(),
      },
      ctx.io,
    );
  },
};
