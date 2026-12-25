/**
 * The process that a fuzzed function runs in: `bun fuzz-worker.ts <file>`, with the job on standard input.
 * It keeps the input that it is trying in the file, for the case that the function never comes back. The
 * report is the last line that it prints, after whatever the code under test printed.
 */
import { ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";
import { inspect } from "node:util";
import {
  type FuzzInputKind,
  type FuzzTarget,
  literalsIn,
  runCrashFuzz,
  runDifferentialFuzz,
} from "../../contexts/quality";

export interface FuzzJob {
  readonly file: string;
  /** The same file in a checkout of the old commit. */
  readonly oldFile?: string;
  readonly name: string;
  readonly kind: FuzzInputKind;
  readonly iterations: number;
  readonly seed: number;
}

export const REPORT = "fuzz-report: ";

const show = (value: unknown): string => inspect(value, { depth: 12, sorted: true });

async function exported(file: string, name: string): Promise<FuzzTarget> {
  const found = (await import(file))[name];
  if (typeof found !== "function") throw new Error(`${file} exports no function "${name}"`);
  return found;
}

async function work(job: FuzzJob, trying: string) {
  // One open file, because a function is called many thousands of times.
  const note = openSync(trying, "w");
  const noted =
    (target: FuzzTarget): FuzzTarget =>
    (input) => {
      ftruncateSync(note);
      writeSync(note, show(input), 0);
      return target(input);
    };
  const now = noted(await exported(job.file, job.name));
  const code = readFileSync(job.file, "utf8");
  if (!job.oldFile) return runCrashFuzz(job.name, now, { ...job, literals: literalsIn(code) });
  const before = noted(await exported(job.oldFile, job.name));
  // The literals of the old version too: a case that was removed is a difference.
  const literals = literalsIn(`${code}\n${readFileSync(job.oldFile, "utf8")}`);
  return runDifferentialFuzz(job.name, before, now, { ...job, literals, show });
}

if (import.meta.main) {
  const job: FuzzJob = await Bun.stdin.json();
  const answer = await work(job, process.argv[2] ?? "").then(
    (report) => ({ report }),
    (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }),
  );
  // The code under test may have left timers or sockets behind.
  process.stdout.write(`\n${REPORT}${JSON.stringify(answer)}\n`, () => process.exit(0));
}
