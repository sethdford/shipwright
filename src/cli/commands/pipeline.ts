import {
  parsePipelineArgs,
  renderPipelineHelp,
  runPipelineCommand,
  validateModelFlags,
} from "../../contexts/delivery";
import type { Command, CommandContext } from "../command";

export const pipelineCommand: Command = {
  name: "pipeline",
  aliases: [],
  summary: "Autonomous delivery pipeline (intake -> plan -> build -> test -> review -> PR)",
  usage: "shipwright pipeline <start|resume|status|abort|approve|list|show> [options]",
  moreFlags: [
    "--ci",
    "--ignore-budget",
    "--detach",
    "--foreground",
    "--resume",
    "--max-iterations <n>",
    "--max-restarts <n>",
    "--template <name>",
    "--fallback-model <model>",
    "--effort <level>",
    "--reviewers <list>",
    "--labels <list>",
    "--fast-test-cmd <cmd>",
    "--slack-webhook <url>",
    "--completed-stages <list>",
  ],
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    const parsed = parsePipelineArgs(args, ctx.env);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      return 1;
    }
    if (parsed.value.kind === "help") {
      ctx.io.out(renderPipelineHelp());
      return 0;
    }
    if (parsed.value.kind === "start" || parsed.value.kind === "resume") {
      const valid = validateModelFlags(parsed.value.options, ctx.env);
      if (!valid.ok) {
        ctx.io.err(`✗ ${valid.error}`);
        return 1;
      }
    }
    const res = await runPipelineCommand(parsed.value, ctx.pipeline(), (line) => ctx.io.out(line));
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error.message}`);
      return 1;
    }
    return res.value.exitCode;
  },
};
