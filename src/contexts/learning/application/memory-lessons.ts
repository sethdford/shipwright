/** `shipwright memory lessons`: hands the lessons from runs on to another machine (ADR-0096). */
import type { LessonFileCounts, MemoryCliPort } from "../ports";
import type { MemoryRunOutcome } from "./memory-outcome";

const USAGE = "Usage: shipwright memory lessons <save|load> <folder>";

const failed = (message: string): MemoryRunOutcome => ({
  exitCode: 1,
  stdout: "",
  stderr: `✗ ${message}\n`,
});

const many = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const told = (c: LessonFileCounts): string =>
  `${many(c.records, "record")} of ${many(c.runs, "run")}`;

export async function runMemoryLessons(
  args: readonly string[],
  port: Pick<MemoryCliPort, "saveRunLessons" | "loadRunLessons">,
): Promise<MemoryRunOutcome> {
  const [verb, folder, ...more] = args;
  if ((verb !== "save" && verb !== "load") || !folder || folder.startsWith("-") || more.length > 0)
    return failed(USAGE);
  const done = await (verb === "save" ? port.saveRunLessons(folder) : port.loadRunLessons(folder));
  if (!done.ok) return failed(`The lessons could not be ${verb}d: ${done.error.message}`);
  const { refused } = done.value;
  return {
    exitCode: 0,
    stdout: `✓ ${verb === "save" ? "Saved" : "Loaded"} ${told(done.value)}\n`,
    stderr: refused > 0 ? `⚠ Left out ${many(refused, "line")} that no run writes\n` : "",
  };
}
