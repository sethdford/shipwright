import { isLinuxHost } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { DemoStageResult } from "../domain/demo";

/** The command line of this Shipwright with the given arguments. */
export type CliResolver = (
  ws: WorkspaceStore,
  subArgs: readonly string[],
) => Promise<readonly string[]>;

/** The programs that some checks need, by the command that shows whether they are there. */
export type DemoProgram = "z3" | "cargo" | "lean" | "linux";

const NAMES: Readonly<Record<DemoProgram, string>> = {
  z3: "z3",
  cargo: "Rust",
  lean: "Lean 4",
  linux: "Linux",
};

/** Lean may also stand where its own installer puts it, which `prove lean` looks for too. */
async function isThere(ws: WorkspaceStore, program: DemoProgram): Promise<boolean> {
  if (program === "linux") return isLinuxHost(ws);
  if (program === "lean" && (await ws.exists(`${ws.home}/.local/lean4/bin/lean`))) return true;
  const asked = await ws.run([program, "--version"], { timeoutMs: 15_000 }).catch(() => null);
  // Only "there is no such program" excuses a check. One that is there and broken has to fail it.
  return asked !== null && asked.exitCode !== 127;
}

/** Runs a check, unless a program that it cannot do without is not installed. */
export async function stageNeeding(
  ws: WorkspaceStore,
  programs: readonly DemoProgram[],
  stage: () => Promise<DemoStageResult>,
): Promise<DemoStageResult> {
  const result = await stage();
  if (result.passed) return result;
  for (const program of programs) {
    if (await isThere(ws, program)) continue;
    const missing = NAMES[program];
    const why = program === "linux" ? "this computer runs no Linux" : `${missing} is not installed`;
    return { ...result, missing, detail: `not run: ${why}` };
  }
  return result;
}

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
