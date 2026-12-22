import { runRegression } from "../../contexts/quality";
import type { Command } from "../command";

export const regressionCommand: Command = {
  name: "regression",
  aliases: [],
  summary: "Capture baselines and detect test/metric regressions",
  usage: "shipwright regression <baseline|check|report|history> [options]",
  moreFlags: ["--markdown"],
  run(args, ctx) {
    return runRegression(args, ctx.regression(), ctx.io);
  },
};
