/**
 * Shipwright v19.0 (ADR-0073 / ADR-0045): Thin CLI runner for the 20 Frontier Moonshots.
 * Built-in sample verification runs ONLY under `shipwright moonshots demo` (ADR-0045).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { runMoonshotsVerify } from "./moonshots-verify";
import { type MoonshotCheckResult, runWave1Checks } from "./moonshots-w1";
import { runWave2Checks } from "./moonshots-w2";
import { runWave3Checks, runWave4Checks } from "./moonshots-w34";

export type { MoonshotCheckResult };

export interface MoonshotCliIO {
  out(line: string): void;
  err(line: string): void;
}

type ParsedArgs =
  | { readonly ok: true; readonly wave: number | null; readonly json: boolean }
  | { readonly ok: false; readonly error: string };

function parseWaveToken(
  raw: string,
  current: number | null,
): { ok: true; val: number } | { ok: false; error: string } {
  if (current !== null) return { ok: false, error: "Duplicate --wave flag" };
  if (!/^[1-4]$/.test(raw))
    return { ok: false, error: `Invalid --wave value: ${raw} (expected 1-4)` };
  return { ok: true, val: Number(raw) };
}

function parseDemoFlags(args: readonly string[]): ParsedArgs {
  let wave: number | null = null;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i] ?? "";
    if (tok === "demo") continue;
    if (tok === "--json") {
      json = true;
      continue;
    }
    if (tok === "--wave" || tok.startsWith("--wave=")) {
      const raw = tok === "--wave" ? (args[++i] ?? "") : tok.slice("--wave=".length);
      const res = parseWaveToken(raw, wave);
      if (!res.ok) return res;
      wave = res.val;
      continue;
    }
    return { ok: false, error: `Unknown option: ${tok}` };
  }
  return { ok: true, wave, json };
}

async function collectWaves(
  wave: number | null,
  ws: WorkspaceStore,
): Promise<MoonshotCheckResult[]> {
  const results: MoonshotCheckResult[] = [];
  if (wave === null || wave === 1) results.push(...(await runWave1Checks(ws)));
  if (wave === null || wave === 2) results.push(...(await runWave2Checks(ws)));
  if (wave === null || wave === 3) results.push(...runWave3Checks());
  if (wave === null || wave === 4) results.push(...(await runWave4Checks(ws)));
  return results;
}

function renderMoonshotResults(
  results: readonly MoonshotCheckResult[],
  passed: boolean,
  passedCount: number,
  json: boolean,
  io: MoonshotCliIO,
): void {
  if (json) {
    io.out(
      JSON.stringify(
        {
          schema: "shipwright-moonshots-v19",
          sampleDemo: true,
          passed,
          passedCount,
          total: results.length,
          results,
        },
        null,
        2,
      ),
    );
    return;
  }
  io.out(
    `Shipwright v19 Moonshots [DEMO ${passed ? "PASS" : "FAIL"}]: ${passedCount}/${results.length} sample checks`,
  );
  for (const r of results) {
    io.out(`  ${r.passed ? "✓" : "✗"} ${r.id} (W${r.wave}) ${r.name} — ${r.detail}`);
  }
}

export async function runMoonshotsCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: MoonshotCliIO,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright moonshots <verify --file <path> [--issue-text <text>]|demo [--wave 1|2|3|4]> [--json]",
    );
    return 0;
  }
  if (args[0] === "verify") return runMoonshotsVerify(args, ws, io);
  const refused = refuseWithoutInput(args, "moonshots", "verify --file <path> | demo", io);
  if (refused !== null) return refused;
  const parsed = parseDemoFlags(args);
  if (!parsed.ok) {
    io.err(`✗ ${parsed.error}`);
    return 2;
  }
  const results = await collectWaves(parsed.wave, ws);
  const passedCount = results.filter((r) => r.passed).length;
  const passed = results.length > 0 && passedCount === results.length;
  renderMoonshotResults(results, passed, passedCount, parsed.json, io);
  return passed ? 0 : 2;
}
