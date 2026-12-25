import {
  parsePipelineArgs,
  renderPipelineHelp,
  runPipelineCommand,
  sendPersonNote,
  validateModelFlags,
} from "../../contexts/delivery";
import type { Command, CommandContext } from "../command";

async function sendMessage(
  message: { readonly issue: string; readonly text: string },
  ctx: CommandContext,
): Promise<number> {
  const { signals } = ctx.pipeline().durability;
  const history = await ctx.workspace().runEvents();
  const sent = await sendPersonNote(signals, history, message, new Date().toISOString());
  if (sent.ok) ctx.io.out(`✓ Sent to run ${sent.value}. It reads the message at its next step.`);
  else ctx.io.err(`✗ ${sent.error.message}`);
  return sent.ok ? 0 : 1;
}

export const pipelineCommand: Command = {
  name: "pipeline",
  aliases: [],
  summary: "Autonomous delivery pipeline (intake -> plan -> build -> test -> review -> PR)",
  usage: "shipwright pipeline <start|resume|status|abort|approve|message|list|show> [options]",
  moreFlags: [
    "--text <message>",
    "--ci",
    "--ignore-budget",
    "--parallel",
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
    if (parsed.value.kind === "message") return sendMessage(parsed.value, ctx);
    const res = await runPipelineCommand(parsed.value, ctx.pipeline(), (line) => ctx.io.out(line));
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error.message}`);
      return 1;
    }
    return res.value.exitCode;
  },
};
