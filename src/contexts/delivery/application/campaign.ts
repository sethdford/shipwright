/**
 * Shipwright v8.0 Pillar 5 (`SWE-EVO`):
 * F2 application use case for `shipwright campaign <plan|verify|rollback>`.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  type CampaignManifest,
  planReleaseCampaign,
  planStackedRollbackAndRebase,
  verifyCampaignContracts,
} from "../domain/campaign";

export interface CampaignIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright campaign — Multi-PR Release Evolution Campaign Engine (SWE-EVO, v8.0)",
  "",
  "USAGE",
  "  shipwright campaign plan --file <campaign.json> [--json]",
  "  shipwright campaign verify --file <campaign.json> [--exports <exports.json>] [--json]",
  "  shipwright campaign rollback --file <campaign.json> --failed <pr-id> [--json]",
  "",
  "EXIT CODES",
  "  0  Campaign plan valid or inter-PR contracts intact",
  "  2  Cycle, missing dependency, or broken inter-PR contract detected",
].join("\n");

interface CampaignFlags {
  readonly sub: string;
  readonly file: string;
  readonly exportsFile: string;
  readonly failedPrId: string;
  readonly json: boolean;
}

function parseCampaignFlags(args: readonly string[]): CampaignFlags {
  const sub = args[0] ?? "help";
  let file = "";
  let exportsFile = "";
  let failedPrId = "";
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if ((a === "--file" || a === "-f") && args[i + 1]) file = args[++i] ?? "";
    else if (a === "--exports" && args[i + 1]) exportsFile = args[++i] ?? "";
    else if (a === "--failed" && args[i + 1]) failedPrId = args[++i] ?? "";
    else if (a === "--json") json = true;
  }
  return { sub, file, exportsFile, failedPrId, json };
}

async function loadManifest(
  file: string,
  ws: WorkspaceStore,
  io: CampaignIO,
): Promise<CampaignManifest | null> {
  if (!file) {
    io.err("Missing --file <campaign.json>\n");
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Campaign manifest not found: ${file}\n`);
    return null;
  }
  try {
    return JSON.parse(raw) as CampaignManifest;
  } catch {
    io.err(`Invalid JSON in campaign manifest: ${file}\n`);
    return null;
  }
}

async function handleVerify(
  manifest: CampaignManifest,
  flags: CampaignFlags,
  ws: WorkspaceStore,
  io: CampaignIO,
): Promise<number> {
  const actual: Record<string, readonly string[]> = {};
  if (flags.exportsFile) {
    const raw = await ws.readText(flags.exportsFile);
    if (raw === null) {
      io.err(`Exports file not found: ${flags.exportsFile}\n`);
      return 1;
    }
    Object.assign(actual, JSON.parse(raw) as Record<string, readonly string[]>);
  } else {
    for (const pr of manifest.prs) actual[pr.id] = pr.exportedContracts;
  }
  const report = verifyCampaignContracts(manifest, actual);
  io.out(
    flags.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `Campaign Contract Verdict: ${report.verdict} (${report.violations.length} violations)\n`,
  );
  return report.verdict === "PASS" ? 0 : 2;
}

/** Runs `shipwright campaign <plan|verify|rollback>`. */
export async function runCampaignCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CampaignIO,
): Promise<number> {
  const flags = parseCampaignFlags(args);
  if (flags.sub === "help" || flags.sub === "--help" || flags.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  const manifest = await loadManifest(flags.file, ws, io);
  if (!manifest) return 1;
  if (flags.sub === "plan") {
    const plan = planReleaseCampaign(manifest);
    io.out(
      flags.json
        ? `${JSON.stringify(plan, null, 2)}\n`
        : `Campaign ${plan.campaignId}: ${wordFor(plan.valid, "VALID", "INVALID")} (${plan.waves.length} waves)\n`,
    );
    return plan.valid ? 0 : 2;
  }
  if (flags.sub === "verify") return handleVerify(manifest, flags, ws, io);
  if (flags.sub === "rollback") {
    if (!flags.failedPrId) {
      io.err("Usage: shipwright campaign rollback --file <campaign.json> --failed <pr-id>\n");
      return 1;
    }
    const rb = planStackedRollbackAndRebase(manifest, flags.failedPrId);
    io.out(
      flags.json
        ? `${JSON.stringify(rb, null, 2)}\n`
        : `Rollback ${rb.failedPrId}: revert [${rb.revertPrIds.join(", ")}], rebase [${rb.rebasePrIds.join(", ")}]\n`,
    );
    return 0;
  }
  io.err(`Unknown campaign subcommand: ${flags.sub}\n\n${HELP_TEXT}\n`);
  return 1;
}
