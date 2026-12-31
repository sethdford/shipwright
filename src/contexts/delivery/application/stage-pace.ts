/** Says so when a stage took much longer than it usually does in this repository. */
import type { PipelineState, StageId } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

interface PaceSource {
  readonly repoRoot: string;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
}

/** A short stage that takes three times as long is still short. */
const WORTH_ASKING_S = 60;

const minutes = (seconds: number): string => `${Math.max(1, Math.round(seconds / 60))} min`;

/** What a finished stage says about its cost: in its value, or in the usage of its failure. */
interface Finished {
  readonly ok: boolean;
  readonly value?: { readonly costUsd?: number };
  readonly error?: { readonly usage?: { readonly costUsd?: number } };
}

/** `build: 12 min, $1.56`, or null for a stage that took no time and no money. */
export function stageBill(stage: StageId, seconds: number, res: Finished): string | null {
  const usd = (res.ok ? res.value?.costUsd : res.error?.usage?.costUsd) ?? 0;
  const parts = [
    ...(seconds >= WORTH_ASKING_S ? [minutes(seconds)] : []),
    ...(usd > 0 ? [`$${usd.toFixed(2)}`] : []),
  ];
  return parts.length > 0 ? `  ${stage}: ${parts.join(", ")}` : null;
}

export interface SlowStage {
  readonly stage: StageId;
  readonly duration_s: number;
  readonly usual_s: number;
  readonly level: "warning" | "critical";
}

/** Runs one stage, and returns what to journal when it was unusually slow. */
export async function atItsPace<T extends Finished>(
  stage: StageId,
  src: PaceSource,
  run: () => Promise<T>,
): Promise<{ readonly result: T; readonly slow: SlowStage | null }> {
  const startedMs = src.ports.now();
  const result = await run();
  const took = Math.round((src.ports.now() - startedMs) / 1000);
  const bill = stageBill(stage, took, result);
  if (bill) src.emit(bill);
  if (!result.ok || took < WORTH_ASKING_S) return { result, slow: null };
  const pace = await src.ports.intelligence?.stagePace?.(src.repoRoot, stage, took);
  if (!pace || pace.level === "normal") return { result, slow: null };
  src.emit(
    `  ⚠ Stage ${stage} took ${minutes(took)}; it usually takes ${minutes(pace.usualSeconds)}`,
  );
  const { level, usualSeconds } = pace;
  return { result, slow: { stage, duration_s: took, usual_s: usualSeconds, level } };
}

/** What `pipeline.started` tells: what the run is about, and in which repository. */
export async function startFacts(template: string, state: PipelineState, src: PaceSource) {
  const repo = await src.ports.intelligence?.repoName?.(src.repoRoot);
  const { goal, issueNumber: issue } = state;
  return { template, goal, issue, ...(repo ? { repo } : {}) };
}
