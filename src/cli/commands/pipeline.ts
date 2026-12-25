import {
  answerRun,
  optionsWithoutEffect,
  type PipelineCommand,
  parsePipelineArgs,
  renderPipelineHelp,
  runInPlace,
  runPipelineCommand,
  sendPersonNote,
  validateModelFlags,
} from "../../contexts/delivery";
import type { Command, CommandContext } from "../command";

const repoHere = (ctx: CommandContext) => ctx.pipeline().intelligence?.repoName?.(".");

async function sendMessage(
  message: { readonly issue: string; readonly text: string },
  ctx: CommandContext,
): Promise<number> {
  const { signals } = ctx.pipeline().durability;
  const history = await ctx.workspace().runEvents();
  const said = { ...message, here: await repoHere(ctx) };
  const sent = await sendPersonNote(signals, history, said, new Date().toISOString());
  if (sent.ok) ctx.io.out(`✓ Sent to run ${sent.value}. It reads the message at its next step.`);
  else ctx.io.err(`✗ ${sent.error.message}`);
  return sent.ok ? 0 : 1;
}

async function sendAnswer(
  { answer, issue, stage, text }: Extract<PipelineCommand, { kind: "answer" }>,
  ctx: CommandContext,
): Promise<number> {
  const { signals } = ctx.pipeline().durability;
  const history = await ctx.workspace().runEvents();
  const said = { kind: answer, issue, stage, text, here: await repoHere(ctx) };
  const sent = await answerRun(signals, history, said, new Date().toISOString());
  if (!sent.ok) {
    ctx.io.err(`✗ ${sent.error.message}`);
    return 1;
  }
  const { runId, stage: at } = sent.value;
  const what = answer === "approve" ? `Approved ${at} of` : "Rejected";
  ctx.io.out(`✓ ${what} run ${runId}.`);
  ctx.io.out(
    "  The daemon acts on it. Without one, run `shipwright pipeline resume` in its folder.",
  );
  return 0;
}

export const pipelineCommand: Command = {
  name: "pipeline",
  aliases: [],
  summary: "Autonomous delivery pipeline (intake -> plan -> build -> test -> review -> PR)",
  usage:
    "shipwright pipeline <start|resume|status|abort|approve|reject|message|list|show> [options]",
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
    const cmd = parsed.value;
    if (cmd.kind === "message") return sendMessage(cmd, ctx);
    if (cmd.kind === "answer") return sendAnswer(cmd, ctx);
    const emit = (line: string) => ctx.io.out(line);
    // Built when the run begins: these ports take the folder that the process is in then.
    const run = (what: PipelineCommand) => runPipelineCommand(what, ctx.pipeline(), emit);
    let res: Awaited<ReturnType<typeof run>>;
    if (cmd.kind === "start" || cmd.kind === "resume") {
      const valid = validateModelFlags(cmd.options, ctx.env);
      if (!valid.ok) {
        ctx.io.err(`✗ ${valid.error}`);
        return 1;
      }
      for (const note of optionsWithoutEffect(cmd.options)) ctx.io.err(`⚠ ${note}`);
      res = await runInPlace(cmd, args, ctx.pipelinePlace(), run, emit);
    } else res = await run(cmd);
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error.message}`);
      return 1;
    }
    return res.value.exitCode;
  },
};
