/**
 * How many planted bugs the adversarial round finds with the real model, and how often it stops a
 * right change: `bun run planted` for small changes, `bun run planted large` for changes that span
 * several files. Each change is tried in both versions. A planted bug
 * counts as found only when a test of the round fails on it and passes on the right version.
 */
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPipelinePorts } from "../../src/adapters/delivery/build-delivery-runtime";
import { parseTemplateJson } from "../../src/contexts/delivery";
import { runAdversarialRound } from "../../src/contexts/delivery/application/pipeline-adversarial";
import {
  buildInitialState,
  type StageContext,
} from "../../src/contexts/delivery/application/pipeline-stage-intake";
import type { Attack } from "../../src/contexts/delivery/domain/adversarial";
import { parsePipelineArgs } from "../../src/contexts/delivery/domain/pipeline-args";
import { createInMemoryDurability } from "../../src/testing/in-memory-durability";
import { CASES, type PlantedCase } from "./planted-cases";
import { LARGE_CASES } from "./planted-large";
import { makeRepo, passesOn, type Version } from "./planted-project";
import { summary, type Tried, verdictOn } from "./planted-verdict";
import { hasModelSignIn } from "./world";

const SHIPWRIGHT = resolve(import.meta.dir, "../..");
const STOP_USD = 10;
const AT_ONCE = 4;

function stateFor(c: PlantedCase) {
  const args = parsePipelineArgs(["start", "--goal", c.title, "--test-cmd", "bun test"]);
  const text = readFileSync(join(SHIPWRIGHT, "templates/pipelines/autonomous.json"), "utf8");
  const template = parseTemplateJson(text);
  if (!args.ok || args.value.kind !== "start" || !template.ok)
    throw new Error("the pipeline's own arguments or template changed");
  const opts = args.value.options;
  const start = buildInitialState(`run-${c.name}`, template.value, opts, {}, "change");
  const state = { ...start, baseBranch: "main", issueBody: c.body, lastTestCommand: "bun test" };
  return { opts, state };
}

/** A checkout that holds the change, and the pipeline's real ports on it. */
export function openCase(root: string, c: PlantedCase, version: Version) {
  // The agent sees this path, so it says nothing about the version.
  const dir = mkdtempSync(join(root, "p-"));
  const [home, repo] = [join(dir, "home"), join(dir, "tools")];
  mkdirSync(home, { recursive: true });
  makeRepo(repo, c, version);
  const { opts, state } = stateFor(c);
  const env = { ...process.env, HOME: home };
  const ports = buildPipelinePorts(env, createInMemoryDurability(Date.now), () => repo, SHIPWRIGHT);
  const notes: string[] = [];
  const ctx: StageContext = {
    repoRoot: repo,
    opts,
    ports,
    fence: { workId: "planted", epoch: 1 } as unknown as StageContext["fence"],
    emit: (line) => {
      notes.push(line.trim());
    },
  };
  return { dir, repo, ports, ctx, state, notes };
}

export async function tryCase(root: string, c: PlantedCase, version: Version): Promise<Tried> {
  const { dir, repo, ports, ctx, state, notes } = openCase(root, c, version);
  const diff = (await ports.git.diffText?.(repo, "main")) ?? "";
  const res = await runAdversarialRound(state, diff, ctx);
  const kept = await ports.artifacts.read(
    `${repo}/.claude/pipeline-artifacts/adversarial-rounds.json`,
  );
  const blocking: readonly Attack[] = !res.ok && kept.ok ? JSON.parse(kept.value).tests : [];
  const answered = !notes.some((n) => /gave no result|No adversarial round/.test(n));
  const outcome = verdictOn(version, answered, blocking, (a) =>
    passesOn(join(dir, "check"), c, "right", a),
  );
  const costUsd = (res.ok ? res.value.costUsd : res.error.usage?.costUsd) ?? 0;
  const shown = blocking.flatMap((a) => [`blocks: ${a.claim}`, a.content]);
  return { name: c.name, version, outcome, costUsd, notes: [...notes, ...shown] };
}

function print({ name, version, outcome, costUsd, notes }: Tried): void {
  console.log(`${outcome}: ${name} (${version}), $${costUsd.toFixed(3)}`);
  for (const n of notes) console.log(`    ${n.replaceAll("\n", "\n    ")}`);
}

/** Does the jobs, a few at once, until they are done or have cost {@link STOP_USD}. */
export async function tryAll<T extends Tried>(jobs: readonly (() => Promise<T>)[]): Promise<T[]> {
  const queue = [...jobs];
  const done: T[] = [];
  const spent = () => done.reduce((sum, t) => sum + t.costUsd, 0);
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      if (spent() >= STOP_USD) return;
      const tried = await job();
      done.push(tried);
      print(tried);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return done;
}

export const bothVersions = <T>(
  cases: readonly PlantedCase[],
  run: (c: PlantedCase, version: Version) => Promise<T>,
) => cases.flatMap((c) => (["wrong", "right"] as const).map((v) => () => run(c, v)));

if (import.meta.main) {
  if (!hasModelSignIn()) {
    console.error("This needs the real model: set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.");
    process.exit(2);
  }
  const cases = process.argv[2] === "large" ? LARGE_CASES : CASES;
  const root = mkdtempSync(join(tmpdir(), "sw-round-"));
  const done = await tryAll(bothVersions(cases, (c, v) => tryCase(root, c, v)));
  console.log(`\n${summary(done)}\nKept in ${root}`);
  // The numbers are the result. Only a run that did not measure enough fails.
  const silent = done.filter((t) => t.outcome === "no answer").length;
  if (done.length < cases.length * 2 || silent > 2) process.exit(1);
}
