/**
 * Runs one test of an adversarial round by itself. The whole suite took three runs for one test, half an
 * hour in a Java project whose suite takes ten minutes, to answer a question about a single file.
 */
import {
  deriveTemplate,
  type RunTemplate,
  redVerdict,
  renderRun,
  testsManyPackages,
} from "../../planning";
import type { Attack } from "../domain/adversarial";
import type { CommandOutcome } from "../ports";
import type { StageContext } from "./pipeline-stage-intake";

/** As for one locked test file. */
const TIMEOUT_MS = 300_000;

/** The command for one test file in `clone`; null when the project's test command does not say how. */
export async function aloneTemplate(
  clone: string,
  testCmd: string,
  ctx: StageContext,
): Promise<RunTemplate | null> {
  if (!ctx.ports.commands.runArgv) return null;
  const manifest = await ctx.ports.artifacts.read(`${clone}/package.json`);
  if (manifest.ok && testsManyPackages(testCmd, manifest.value)) return null;
  return deriveTemplate(testCmd);
}

/** `fails`: twice, with the output. `holds`: it passes, or does not even parse. `unclear`: ask the suite. */
export type AloneAnswer =
  { readonly kind: "fails"; readonly output: string } | { readonly kind: "holds" | "unclear" };

/** The file must be there already. It is a new one, so nothing but this change can have broken it. */
export async function runAlone(
  attack: Attack,
  clone: string,
  template: RunTemplate,
  ctx: StageContext,
): Promise<AloneAnswer> {
  const argv = renderRun(template, attack.path, attack.content);
  let last: CommandOutcome | null = null;
  // Twice, because a flaky test proves nothing.
  for (let i = 0; i < 2; i++) {
    const res = await ctx.ports.commands.runArgv?.(argv, clone, TIMEOUT_MS);
    if (!res?.ok) return { kind: "unclear" };
    last = res.value;
    const { passed, timedOut, tail, output = tail } = last;
    const run = { exitCode: passed ? 0 : 1, timedOut, output };
    const { ok, reason } = redVerdict(run, attack.path, []);
    if (reason === "passed" || reason === "test_broken") return { kind: "holds" };
    if (!ok) return { kind: "unclear" };
  }
  return { kind: "fails", output: last?.tail ?? "" };
}
