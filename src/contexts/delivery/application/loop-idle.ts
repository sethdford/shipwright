/** Whether a build-loop iteration moved the change forward. */
import type { StucknessSample } from "../domain/loop-convergence";

/**
 * Progress is a change since the last iteration. The insertions count the whole diff since the
 * loop started, so an iteration that changed nothing still showed "+49 (progress: yes)": on #9277
 * eleven idle iterations spent $23 and the circuit breaker never tripped.
 */
export function progressOf(
  insertions: number,
  diffHash: string,
  samples: readonly StucknessSample[],
  minLines: number,
): "yes" | "minimal" | "none" {
  const last = samples.at(-1)?.diffHash;
  if (diffHash !== "" && last === diffHash) return "none";
  return insertions >= minLines ? "yes" : "minimal";
}

/** How many iterations in a row left the diff exactly as the one before them. */
export function idleIterations(samples: readonly StucknessSample[]): number {
  const hashes = samples.map((s) => s.diffHash);
  let idle = 0;
  for (let i = hashes.length - 1; i > 0 && hashes[i] !== "" && hashes[i] === hashes[i - 1]; i--)
    idle++;
  return idle;
}
