/** Application use case for `shipwright twin` — Ephemeral Production-Twin Sandbox (F2). */
import type { FileReader } from "../../../shared/kernel/ports";
import {
  applyChaosPreset,
  DEFAULT_TWIN_MANIFEST,
  evaluateReplayOutcomes,
  parseTwinArgs,
  renderTwinHelp,
  renderTwinReport,
  type TwinManifest,
  validateTwinManifest,
} from "../domain/twin-env";
import type { TwinRuntimePort } from "../twin-ports";

export interface TwinIO {
  out(line: string): void;
  err(line: string): void;
}

async function loadManifest(
  path: string | undefined,
  demo: boolean,
  files: FileReader,
  io: TwinIO,
): Promise<TwinManifest | null> {
  if (!path && demo) return DEFAULT_TWIN_MANIFEST;
  if (!path) {
    io.err("✗ twin: pass --manifest <file.json> or --demo");
    return null;
  }
  const res = await files.readText(path);
  if (!res.ok) {
    io.err(`✗ twin: cannot read manifest ${path}: ${res.error.message}`);
    return null;
  }
  try {
    return JSON.parse(res.value) as TwinManifest;
  } catch (e) {
    io.err(`✗ twin: invalid JSON manifest ${path}: ${String(e)}`);
    return null;
  }
}

export async function runTwin(
  args: readonly string[],
  runtime: TwinRuntimePort,
  files: FileReader,
  io: TwinIO,
): Promise<number> {
  const parsed = parseTwinArgs(args);
  if (parsed.subcommand === "help") {
    io.out(renderTwinHelp());
    return 0;
  }
  const base = await loadManifest(parsed.manifestPath, args.includes("--demo"), files, io);
  if (!base) return 1;
  const manifest =
    parsed.subcommand === "chaos" ? applyChaosPreset(base, parsed.chaosRate ?? 1.0) : base;
  const check = validateTwinManifest(manifest);
  if (!check.ok) {
    io.err(`✗ twin: invalid manifest: ${check.errors.join("; ")}`);
    return 1;
  }
  if (parsed.subcommand === "plan") {
    io.out(
      parsed.json
        ? JSON.stringify(manifest, null, 2)
        : `Twin plan: ${manifest.name} (${manifest.services.length} services, ${manifest.replay.length} replay steps, ${manifest.faults.length} chaos rules)`,
    );
    return 0;
  }
  const exec = await runtime.executeReplay(manifest);
  const report = evaluateReplayOutcomes(manifest, exec.outcomes, exec.postgresReachable);
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderTwinReport(report));
  return report.sloPassed ? 0 : 2;
}
