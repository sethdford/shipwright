/**
 * Asks a test that failed in the whole suite, and not on the base, once more by itself. A Java project's timing
 * test sent a right change back to the build, which had nothing to repair, for another run of 25 minutes.
 */
import { greenVerdict, type RunTemplate, renderRun } from "../../planning";
import { testFileOf } from "../domain/test-file-of";
import { saysTestsPassed } from "../domain/test-report";
import { aloneTemplate } from "./pipeline-attack-alone";
import type { StageContext } from "./pipeline-stage-intake";

/** A change that breaks more than this is no matter of chance. */
const MAX_FILES = 3;
/** One pass may be luck too. */
const RUNS = 2;
const TIMEOUT_MS = 300_000;

/** The files of all failed tests; null when one is unknown, or the change wrote it: then its failure counts. */
async function filesOf(
  names: readonly string[],
  baseBranch: string,
  { ports: { git }, repoRoot }: StageContext,
): Promise<readonly string[] | null> {
  const tracked = await git.trackedFiles?.(repoRoot);
  const changed = await git.changedFiles?.(repoRoot, baseBranch);
  if (!tracked || !changed) return null;
  const files = new Set<string>();
  for (const name of names) {
    const file = testFileOf(name, tracked);
    if (!file || changed.includes(file)) return null;
    files.add(file);
  }
  return files.size <= MAX_FILES ? [...files] : null;
}

async function passesTwice(file: string, template: RunTemplate, ctx: StageContext) {
  const content = await ctx.ports.artifacts.read(`${ctx.repoRoot}/${file}`);
  const argv = renderRun(template, file, content.ok ? content.value : "");
  for (let i = 0; i < RUNS; i++) {
    const res = await ctx.ports.commands.runArgv?.(argv, ctx.repoRoot, TIMEOUT_MS);
    if (!res?.ok) return false;
    const { passed, timedOut, tail, output = tail } = res.value;
    const { ok } = greenVerdict({ exitCode: passed ? 0 : 1, timedOut, output });
    if (!ok || !saysTestsPassed(output)) return false;
  }
  return true;
}

/** True only when every one of the tests' files ran and passed, each time. */
export async function passByThemselves(
  names: readonly string[],
  testCmd: string,
  baseBranch: string,
  ctx: StageContext,
): Promise<boolean> {
  if (names.length === 0) return false;
  const template = await aloneTemplate(ctx.repoRoot, testCmd, ctx);
  const files = template && (await filesOf(names, baseBranch, ctx));
  if (!files) return false;
  for (const file of files) if (!(await passesTwice(file, template, ctx))) return false;
  return true;
}
