import { runPredict } from "../../contexts/intelligence";
import type { Command } from "../command";

export const predictCommand: Command = {
  name: "predict",
  aliases: [],
  summary: "The odds of the next run, slow stages and failures that come back, from earlier runs",
  usage: "shipwright predict <risk|anomaly|baseline|prevent|help>",
  needs: {
    risk: ["<text>|--issue"],
    anomaly: ["<metric>", "<seconds>"],
    baseline: ["<metric>", "<seconds>"],
    prevent: ["<stage>"],
  },
  notBuilt: {
    patrol: "Use `shipwright hygiene` or `shipwright doctor`.",
  },
  run(args, ctx) {
    return runPredict(args, ctx.workspace(), ctx.io);
  },
};
