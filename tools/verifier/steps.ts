/**
 * Writes what each agent did as numbers (`steps.json`) beside its result, from the transcript that stays
 * private. The numbers hold no text, so they may be published with the results.
 *
 *   bun tools/verifier/steps.ts <job folder…>
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { trajectoryOf } from "../../src/contexts/quality";
import { byCodeUnit } from "../../src/shared/kernel/order";
import { tryFolders } from "./labels";

/** Shipwright keeps one file for each call, and Harbor one for its own Claude Code. */
function streamOf(agent: string): string {
  const kept = join(agent, "transcripts");
  const files = existsSync(kept)
    ? readdirSync(kept)
        .sort(byCodeUnit)
        .map((f) => join(kept, f))
    : [join(agent, "claude-code.txt")].filter((f) => existsSync(f));
  return files.map((f) => readFileSync(f, "utf8")).join("\n");
}

export function writeSteps(jobs: readonly string[]): number {
  const written = tryFolders(jobs).filter((dir) => {
    const steps = trajectoryOf(streamOf(join(dir, "agent")));
    if (steps) writeFileSync(join(dir, "agent", "steps.json"), `${JSON.stringify(steps)}\n`);
    return steps !== null;
  });
  return written.length;
}

if (import.meta.main) {
  const jobs = process.argv.slice(2).filter((d) => existsSync(d));
  console.log(`${writeSteps(jobs)} tries have their steps`);
}
