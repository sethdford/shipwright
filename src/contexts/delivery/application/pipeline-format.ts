/** The repository's own formatter, on the change and on nothing else. */
import type { StageContext } from "./pipeline-stage-intake";

const FORMAT_TIMEOUT_MS = 300_000;
/** Lines of a failed formatter's output kept in the log, so a retro can see why it failed. */
const FORMAT_TAIL_LINES = 12;

/** Whether the formatter would change most of the project's files of the kinds that it changed. */
async function isUnused(ctx: StageContext, dir: string, changed: readonly string[]) {
  const all = (await ctx.ports.git.countLike?.(dir, changed)) ?? 0;
  return changed.length > all / 2 && all > 0;
}

/**
 * Runs the repository's own formatter on the candidate before its patch is judged. Agents left
 * unsorted imports twice in a row (#9205, #9222); CI's lint failed, the steward had to fix it, and a
 * PR the steward fixed always waits for a person. A formatter that fails changes nothing here.
 *
 * Most formatters take the whole repository, and few repositories are formatted throughout: one run
 * put 90 files into a change of three. So the files that the change does not touch are put back.
 *
 * Some projects configure a formatter and use only its linter. There it rewrites whole files, and hides a
 * change of 100 lines among 500 others. When it wants to change most files of the project, it is not used.
 */
export async function formatCandidate(
  ctx: StageContext,
  dir: string,
  baseSha: string,
): Promise<void> {
  const { git, commands } = ctx.ports;
  const cmd = (await git.detectFormatCmd?.(dir)) ?? "";
  if (!cmd) return;
  const touched = await git.filesUnlike?.(dir, baseSha);
  const committed = (await git.filesUnlike?.(dir, "HEAD"))?.length === 0;
  const r = await commands.run(cmd, dir, FORMAT_TIMEOUT_MS);
  if (touched) {
    const own = new Set(touched);
    const others = ((await git.filesUnlike?.(dir, baseSha)) ?? []).filter((f) => !own.has(f));
    await git.putBack?.(dir, others);
    if (committed && (await isUnused(ctx, dir, others))) {
      await git.putBack?.(dir, touched);
      return ctx.emit(`  Not formatted: \`${cmd}\` would change most files of this project`);
    }
  }
  if (r.ok && r.value.passed) return ctx.emit(`  Formatted the change with \`${cmd}\``);
  ctx.emit(`  ⚠ \`${cmd}\` failed; the change goes on as it is`);
  const why = r.ok ? r.value.tail : r.error.message;
  for (const line of why.trim().split("\n").slice(-FORMAT_TAIL_LINES)) ctx.emit(`    ${line}`);
}
