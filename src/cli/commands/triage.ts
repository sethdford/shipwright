/** CLI command for `shipwright triage`. */
import { renderTriageHelp, runTriage } from "../../contexts/planning";
import type { Command } from "../command";

export const triageCommand: Command = {
  name: "triage",
  aliases: [],
  summary: "Intelligent issue labeling, prioritization, and team recommendation",
  usage: renderTriageHelp().trimEnd(),
  async run(args, ctx) {
    const outcome = await runTriage(args, ctx.triage());
    if (outcome.stdout) ctx.io.out(outcome.stdout.replace(/\n$/, ""));
    if (outcome.stderr) ctx.io.err(outcome.stderr.replace(/\n$/, ""));
    return outcome.exitCode;
  },
};
