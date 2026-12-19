import { runPredict } from "../../contexts/intelligence";
import type { Command } from "../command";

export const predictCommand: Command = {
  name: "predict",
  aliases: [],
  summary: "Predictive risk scoring, anomaly detection and EMA baselines",
  usage: "shipwright predict <risk|anomaly|baseline|prevent|patrol|help>",
  run(args, ctx) {
    return runPredict(args, ctx.workspace(), ctx.io);
  },
};
