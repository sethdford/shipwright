/** CLI command for `shipwright decompose`. */
import { renderDecomposeHelp, runDecompose } from "../../contexts/planning";
import type { Command } from "../command";

export const decomposeCommand: Command = {
  name: "decompose",
  aliases: [],
  summary: "Issue complexity analysis and DAG wave scheduling",
  usage: renderDecomposeHelp().trimEnd(),
  moreFlags: ["--version"],
  async run(args, ctx) {
    const outcome = await runDecompose(args, ctx.decompose(), ctx.version, ctx.split);
    if (outcome.stdout) ctx.io.out(outcome.stdout.replace(/\n$/, ""));
    if (outcome.stderr) ctx.io.err(outcome.stderr.replace(/\n$/, ""));
    return outcome.exitCode;
  },
};
