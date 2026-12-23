import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import type { StageContext } from "./pipeline-stage-intake";

/** A rate limit lasts longer than the short outages that the GitHub adapter waits out by itself. */
const WAITS_MS = [5_000, 30_000, 60_000] as const;

/**
 * Asks GitHub until it answers. The whole run is paid for by the time it wants to merge, so a
 * minute without GitHub must not throw it away. Only for reads: `ask` can run four times.
 */
export async function untilGithubAnswers<T>(
  ctx: StageContext,
  ask: () => Promise<Result<T, AdapterError>>,
): Promise<Result<T, AdapterError>> {
  let answer = await ask();
  for (const ms of WAITS_MS) {
    if (answer.ok || answer.error.kind !== "transient") return answer;
    ctx.emit(`  GitHub does not answer (${answer.error.message}); asking again in ${ms / 1000} s`);
    await ctx.ports.sleep?.(ms);
    answer = await ask();
  }
  return answer;
}
