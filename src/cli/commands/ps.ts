import { parsePsArgs, renderPsHelp, runPs } from "../../contexts/observability";
import type { Command } from "../command";

const usage = renderPsHelp().trimEnd();

export const psCommand: Command = {
  name: "ps",
  aliases: [],
  summary: "Show running agent process status across tmux windows",
  usage,
  async run(argv, ctx): Promise<number> {
    const parsed = parsePsArgs(argv);
    if (!parsed.ok) {
      ctx.io.err(parsed.error);
      ctx.io.out(usage);
      return 1;
    }
    if (parsed.mode === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const result = await runPs(argv, ctx.observability().ps);
    if (result.stdout) ctx.io.out(result.stdout.replace(/\n$/, ""));
    if (result.stderr) ctx.io.err(result.stderr.replace(/\n$/, ""));
    return result.exitCode;
  },
};
