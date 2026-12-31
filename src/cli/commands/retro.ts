/** Thin CLI command for `shipwright retro`. */
import { MAX_OPEN_RETRO, type RetroFilePorts, runRetro } from "../../contexts/learning";
import { checkIntake } from "../../contexts/orchestration";
import type { Command, CommandContext } from "../command";

/** The label `intake check` counts and dedupes retro-filed issues under. */
const RETRO_LABEL = "retro";

/** Wires `retro runs --file` to the intake gate, the run leases and the fenced GitHub writer. */
function retroFiler(ctx: CommandContext): RetroFilePorts {
  const daemon = ctx.daemon();
  return {
    earlier: () => daemon.safety.issues.filed(RETRO_LABEL),
    queue: daemon.durability.queue,
    intake: (title) => checkIntake(daemon.safety, title, RETRO_LABEL, MAX_OPEN_RETRO),
    createIssue: (fence, key, input) => daemon.githubWriter.createPatrolIssue(fence, key, input),
  };
}

export const retroCommand: Command = {
  name: "retro",
  aliases: [],
  summary: "Autonomous sprint retrospective analysis, history, and improvement actions",
  usage: "shipwright retro <summary|actions|history|runs|generate|help> [options]",
  moreFlags: ["--version", "--days <n>"],
  async run(args, ctx) {
    const io = {
      out: (line: string) => ctx.io.out(`${line}\n`),
      err: (line: string) => ctx.io.err(`${line}\n`),
    };
    return runRetro(args, ctx.retro(), ctx.version, io, () => retroFiler(ctx));
  },
};
