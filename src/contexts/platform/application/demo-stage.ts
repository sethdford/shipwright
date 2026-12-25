import type { DemoStageResult } from "../domain/demo";

/** Runs one stage of the demo and takes its time. A stage that throws has not passed. */
export async function timedStage(
  id: string,
  title: string,
  stage: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  const { passed, detail } = await stage().catch((cause: unknown) => ({
    passed: false,
    detail: cause instanceof Error ? cause.message : String(cause),
  }));
  return { id, title, passed, durationMs: Math.max(1, Date.now() - start), detail };
}
