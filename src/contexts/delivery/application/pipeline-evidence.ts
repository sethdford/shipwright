/** Keeps what each build of a run went through, and gives it to the reviewers as a map (ADR-0086). */
import { redact } from "../../quality";
import type { PipelineState } from "../domain/pipeline-types";
import { addBuild, buildsOf, evidenceMap, readBuildHistory } from "../domain/review-evidence";
import type { StageContext } from "./pipeline-stage-intake";
import { tryJsonObject } from "./pipeline-stage-pcc";

const fileOf = (ctx: StageContext, name: string) =>
  `${ctx.repoRoot}/.claude/pipeline-artifacts/${name}`;

async function readJson(ctx: StageContext, name: string) {
  const raw = await ctx.ports.artifacts.read(fileOf(ctx, name));
  return tryJsonObject(raw.ok ? raw.value : undefined);
}

const FILE = "build-evidence.json";

/** Writes down a build whose patch landed. Its log can hold a key that a test printed. */
export async function keepBuildEvidence(
  state: PipelineState,
  output: string,
  ctx: StageContext,
): Promise<void> {
  const kept = await readJson(ctx, FILE);
  const next = addBuild(kept, state.runId, readBuildHistory(redact(output)));
  await ctx.ports.artifacts.write(fileOf(ctx, FILE), `${JSON.stringify(next, null, 2)}\n`);
}

/** The map for the reviewers, or "" when nothing was recorded. The `test` stage has just written its part. */
export async function loadEvidenceMap(state: PipelineState, ctx: StageContext): Promise<string> {
  const [lock, results, builds] = await Promise.all([
    readJson(ctx, "acceptance-lock.json"),
    readJson(ctx, "test-results.json"),
    readJson(ctx, FILE),
  ]);
  return evidenceMap({
    ...(lock ? { lock } : {}),
    ...(state.testsPassed && state.lastTestCommand ? { testCommand: state.lastTestCommand } : {}),
    testCounts: results?.summary,
    coverage: state.coverage ?? "",
    oldFailures: state.oldFailures ?? [],
    builds: buildsOf(builds, state.runId),
  });
}
