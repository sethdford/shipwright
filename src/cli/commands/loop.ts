import {
  type GoalToCut,
  type LoopOptions,
  NO_RESTARTS,
  parseLoopArgs,
  renderLoopHelp,
  runLoop,
  runLoopInCopy,
} from "../../contexts/delivery";
import { cutGoal } from "../../contexts/planning";
import { ok } from "../../shared/kernel/result";
import type { Command, CommandContext } from "../command";

/** Claude's parts of a goal, in the shape that the build knows. */
async function partsOf(ctx: CommandContext, goal: GoalToCut) {
  const cut = await cutGoal(ctx.decompose(), goal);
  if (!cut.ok) return cut;
  const id = (i: number) => `part-${i + 1}`;
  const parts = cut.value.parts.map((p, i) => ({
    id: id(i),
    title: p.title,
    description: [p.description, ...(p.acceptance_criteria ?? []).map((c) => `- ${c}`)].join("\n"),
    dependsOn: p.depends_on.map(id),
  }));
  return ok({ ...cut.value, parts });
}

/** Finds the project's own test command when the person names none, as the docs say. */
async function withTests(opts: LoopOptions, ctx: CommandContext): Promise<LoopOptions> {
  if (opts.testCmd || opts.fastTestCmd || opts.lockFile) return opts;
  const testCmd = await ctx.pipeline().git.detectTestCmd(opts.repoOverride ?? ctx.loop().cwd());
  if (testCmd) ctx.io.out(`✓ Each round has to pass \`${testCmd}\` (--test-cmd changes that)`);
  else ctx.io.err("⚠ No tests were found, so nothing checks the work. Name them with --test-cmd");
  return { ...opts, testCmd };
}

/** Finds the quick checks that the project asks of every build (`check:build` in package.json). */
async function withChecks(opts: LoopOptions, ctx: CommandContext): Promise<LoopOptions> {
  const dir = opts.repoOverride ?? ctx.loop().cwd();
  const checkCmd = (await ctx.pipeline().git.detectBuildCheckCmd?.(dir)) ?? "";
  return checkCmd ? { ...opts, checkCmd } : opts;
}

async function start(asked: LoopOptions, ctx: CommandContext) {
  const opts = await withChecks(await withTests(asked, ctx), ctx);
  const emit = (line: string) => ctx.io.out(line);
  if (!opts.useWorktree) return runLoop(opts, ctx.loop(), emit);
  const { handoff, loopRunner } = ctx.pipeline();
  const ports = {
    loop: ctx.loop(),
    handoff,
    loopRunner,
    cutGoal: (goal: GoalToCut) => partsOf(ctx, goal),
  };
  return runLoopInCopy(opts, ports, emit);
}

export const loopCommand: Command = {
  name: "loop",
  aliases: [],
  summary: "Continuous autonomous Claude Code agent loop until goal & tests pass",
  usage: "shipwright loop <goal> [--max-iterations N] [--test-cmd CMD] [--agents N] [--resume]",
  moreFlags: ["--session-continuity", "--no-session-continuity", "--max-restarts <n>"],
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    const parsed = parseLoopArgs(args, ctx.env);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      return 1;
    }
    if (parsed.value.kind === "help") {
      ctx.io.out(renderLoopHelp(ctx.version));
      return 0;
    }
    const { options } = parsed.value;
    if (options.maxRestarts !== undefined) ctx.io.err(`⚠ ${NO_RESTARTS}`);
    const res = await start(options, ctx);
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error.message}`);
      return 1;
    }
    return res.value.exitCode;
  },
};
