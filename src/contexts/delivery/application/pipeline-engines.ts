/**
 * The v19 engines that judge a change in `compound_quality` (ADR-0088): contract and hardware code always,
 * and a project's own records when its template asks for that.
 */
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState, PipelineTemplate } from "../domain/pipeline-types";
import { stageConfig } from "../domain/stage-settings";
import {
  type EngineVerdict,
  engineSettingsProblem,
  enginesOn,
  judgeRecords,
  readRecords,
} from "./engine-checks";
import type { StageContext, StageResult } from "./pipeline-stage-intake";
import { TEST_TIMEOUT_MS } from "./pipeline-stage-test";
import { crateRoots, newFindings, saysNoStd, specialLanguage } from "./special-sources";

/** What is wrong with the checks that a template turns on; said before a run spends anything. */
export function templateProblem(template: PipelineTemplate): string {
  const stage = template.stages.find((s) => s.id === "compound_quality" && s.enabled);
  const problem = stage ? engineSettingsProblem(stage.config) : "";
  return problem && `The template's compound_quality settings cannot be used: ${problem}`;
}

const MAX_SHOWN = 20;

type ReadSource = (path: string) => Promise<string | null>;
const readerOf =
  (ctx: StageContext, root: string): ReadSource =>
  async (path) => {
    const raw = await ctx.ports.artifacts.read(`${root}/${path}`);
    return raw.ok ? raw.value : null;
  };

/** Calls `use` with a reader of the commit where the branch left its base, or with one that finds nothing. */
async function onBase<T>(
  state: PipelineState,
  ctx: StageContext,
  use: (read: ReadSource) => Promise<T>,
) {
  const { git, handoff } = ctx.ports;
  const base = await git.forkPoint?.(ctx.repoRoot, state.baseBranch);
  const clone = base ? await handoff.prepare(ctx.repoRoot, base) : null;
  if (!clone?.ok) return use(async () => null);
  try {
    return await use(readerOf(ctx, clone.value));
  } finally {
    await handoff.cleanup(clone.value);
  }
}

/** A Rust file counts only when its crate is `no_std`: elsewhere a panic is fine. */
async function isSpecial(path: string, read: ReadSource): Promise<boolean> {
  const language = specialLanguage(path);
  if (language !== "rust-nostd") return language !== null;
  const roots = await Promise.all(crateRoots(path).map(read));
  return roots.some((text) => text !== null && saysNoStd(text));
}

/** What the change adds to the findings in contracts, hardware and firmware code. */
async function sourceFindings(state: PipelineState, ctx: StageContext) {
  const changed = await ctx.ports.git.changedFiles?.(ctx.repoRoot, state.baseBranch);
  const now = readerOf(ctx, ctx.repoRoot);
  const special: string[] = [];
  for (const path of changed ?? []) if (await isSpecial(path, now)) special.push(path);
  if (special.length === 0) return { files: 0, wrong: [] };
  const wrong = await onBase(state, ctx, (before) =>
    Promise.all(
      special.map(async (path) => {
        const language = specialLanguage(path);
        return language ? newFindings(path, language, await now(path), await before(path)) : [];
      }),
    ),
  );
  return { files: special.length, wrong: wrong.flat() };
}

/** Runs the project's command, as its tests run: without a sign-in to anything. */
async function recordVerdicts(state: PipelineState, ctx: StageContext) {
  const config = stageConfig(state, "compound_quality");
  const problem = engineSettingsProblem(config);
  if (enginesOn(config).length === 0) return ok<readonly EngineVerdict[]>([]);
  if (problem) return err({ kind: "failed" as const, message: problem, nothingToRepair: true });
  const cmd = String(config.evidence_cmd).trim();
  const ran = await ctx.ports.commands.run(cmd, ctx.repoRoot, TEST_TIMEOUT_MS);
  if (!ran.ok) return ran;
  const { passed, tail, output = tail } = ran.value;
  if (!passed) return err({ kind: "failed" as const, message: `\`${cmd}\` failed:\n${tail}` });
  return ok<readonly EngineVerdict[]>(
    judgeRecords(config, readRecords(output, enginesOn(config)) ?? {}),
  );
}

function sayVerdict({ title, judged, wrong }: EngineVerdict, ctx: StageContext): void {
  const mark = wrong.length > 0 ? `✗ ${title}: ${wrong.length} problem(s)` : `✓ ${title}`;
  ctx.emit(`  ${mark}, ${judged} checked`);
}

/** Stops the change for what the engines find, so that the build repairs it. */
export async function runEngineChecks(
  state: PipelineState,
  ctx: StageContext,
): Promise<StageResult> {
  const sources = await sourceFindings(state, ctx);
  const records = await recordVerdicts(state, ctx);
  if (!records.ok) return records;
  const { files, wrong: found } = sources;
  const code = {
    id: "code",
    title: "Contracts, hardware and firmware",
    judged: files,
    wrong: found,
  };
  const verdicts = files > 0 ? [code, ...records.value] : records.value;
  if (verdicts.length === 0) return ok({});
  const file = `${ctx.repoRoot}/.claude/pipeline-artifacts/engine-checks.json`;
  await ctx.ports.artifacts.write(file, `${JSON.stringify(verdicts, null, 2)}\n`);
  for (const v of verdicts) sayVerdict(v, ctx);
  const wrong = verdicts.flatMap((v) => v.wrong.map((w) => `${v.title}: ${w}`));
  if (wrong.length === 0) return ok({});
  const more = wrong.length > MAX_SHOWN ? [`and ${wrong.length - MAX_SHOWN} more`] : [];
  const list = [...wrong.slice(0, MAX_SHOWN), ...more].map((w) => `- ${w}`).join("\n");
  return err({ kind: "failed", message: `The project's checks refuse this change:\n${list}` });
}
