/**
 * Runs the tests of each saved change of a task against the other changes, in the task's own container. It
 * asks no model and costs nothing. It answers whether two changes that were made apart from each other, and that pass each
 * other's tests, are right more often than one that only passes its own.
 *
 *   bun tools/benchmark/cross.ts play <tasks> <new folder> <job folder…>    # Docker and harbor
 *   bun tools/benchmark/cross.ts report <folder…>
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tryFolders } from "../verifier/labels";
import type { Cell } from "./cross-command";
import { type CrossTask, renderCross } from "./cross-report";
import { trialOf } from "./trials";

interface Saved {
  readonly id: string;
  readonly solved: boolean;
  readonly vouched: boolean | null;
  readonly patch: string;
}

/** The graded changes of a task; the same change twice says nothing. */
function savedFor(task: string, jobs: readonly string[]): readonly Saved[] {
  const found = new Map<string, Saved>();
  for (const dir of [...tryFolders(jobs)].sort()) {
    const trial = trialOf(JSON.parse(readFileSync(join(dir, "result.json"), "utf8")));
    const file = join(dir, "agent", "change.patch");
    if (trial.task !== task || !existsSync(file)) continue;
    const patch = readFileSync(file, "utf8");
    const graded = trial.outcome === "solved" || trial.outcome === "wrong";
    if (!graded || !patch.trim() || found.has(patch)) continue;
    const n = [...found.values()].filter((s) => s.id.startsWith(`${trial.agent}.`)).length + 1;
    const solved = trial.outcome === "solved";
    found.set(patch, { id: `${trial.agent}.${n}`, solved, vouched: trial.vouched, patch });
  }
  return [...found.values()];
}

async function play(tasks: string, out: string, jobs: readonly string[]): Promise<void> {
  const script = resolve(out, "cross-run.js");
  mkdirSync(out, { recursive: true });
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "cross-run.ts")],
    target: "bun",
  });
  const [js] = built.outputs;
  if (!js) throw new Error(`cross-run.ts does not build: ${built.logs.join("; ")}`);
  writeFileSync(script, await js.text());
  for (const task of readdirSync(tasks).sort()) {
    const saved = savedFor(task, jobs);
    if (saved.length < 2) {
      console.log(`${task}: fewer than two changes`);
      continue;
    }
    const work = resolve(out, task);
    mkdirSync(join(work, "patches"), { recursive: true });
    for (const s of saved) writeFileSync(join(work, "patches", `${s.id}.patch`), s.patch);
    const argv = [
      ...["harbor", "run", "-p", join(tasks, task), "-y", "-q", "-o", join(work, "jobs")],
      ...[
        "-a",
        "contestants:CrossTests",
        "--ak",
        `script=${script}`,
        "--ak",
        `bun=${process.execPath}`,
      ],
      ...["--ak", `patches=${join(work, "patches")}`, "--disable-verification"],
      ...[
        "--agent-timeout-multiplier",
        "2",
        "--override-cpus",
        "4",
        "--override-memory-mb",
        "12288",
      ],
    ];
    const env = { ...process.env, PYTHONPATH: import.meta.dir };
    const harbor = Bun.spawn(argv, { env, stdout: "pipe", stderr: "inherit" });
    const said = await new Response(harbor.stdout).text();
    await harbor.exited;
    const [dir] = readdirSync(join(work, "jobs")).flatMap((j) =>
      tryFolders([join(work, "jobs", j)]),
    );
    const file = dir ? join(dir, "agent", "cross.json") : "";
    if (!existsSync(file)) {
      console.log(`${task}: no result\n${said.slice(-1500)}`);
      continue;
    }
    const ran = JSON.parse(readFileSync(file, "utf8")) as {
      commands: Record<string, string[]>;
      cells: Record<string, Record<string, Cell[]>>;
    };
    const changes = saved.map(({ patch: _, ...s }) => s);
    writeFileSync(join(out, `${task}.cross.json`), JSON.stringify({ task, changes, ...ran }));
    console.log(`CROSS ${JSON.stringify({ task, changes, ...ran })}`);
  }
}

const [what, ...args] = process.argv.slice(2);
if (what === "play" && args.length >= 3) {
  const [tasks = "", out = "", ...jobs] = args;
  await play(resolve(tasks), resolve(out), jobs);
} else if (what === "report" && args.length > 0) {
  const all = args.flatMap((dir) =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".cross.json"))
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as CrossTask),
  );
  console.log(renderCross(all));
} else {
  console.error("Usage: cross.ts play <tasks> <new folder> <job folder…> | report <folder…>");
  process.exit(2);
}
