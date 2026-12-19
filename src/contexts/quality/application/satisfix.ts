/**
 * Pillar 2 (v7.0): F2 application use case for `shipwright satisfix verify`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { evaluateSatisfix, type RequirementBinding, type SatisfixReport } from "../domain/satisfix";

export interface SatisfixIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright satisfix — Anti-Satisficing 100% Requirement Traceability Gate (v7.0)",
  "",
  "USAGE",
  "  shipwright satisfix verify --spec <spec.json> --evidence <ev.json> [--diff <patch>] [--json]",
  "",
  "EXIT CODES",
  "  0  100% REQ-NNN coverage verified with zero satisficing signals",
  "  2  Unbound/failed requirements or satisficing shortcuts detected",
].join("\n");

interface ParsedArgs {
  readonly sub: string;
  readonly specPath: string;
  readonly evidencePath: string;
  readonly diffPath: string;
  readonly json: boolean;
}

function parseSatisfixArgs(args: readonly string[]): ParsedArgs {
  const sub = args[0] ?? "help";
  let specPath = "";
  let evidencePath = "";
  let diffPath = "";
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--spec" && args[i + 1]) specPath = args[++i] ?? "";
    else if (a === "--evidence" && args[i + 1]) evidencePath = args[++i] ?? "";
    else if (a === "--diff" && args[i + 1]) diffPath = args[++i] ?? "";
    else if (a === "--json") json = true;
  }
  return { sub, specPath, evidencePath, diffPath, json };
}

function extractReqIds(specRaw: string): readonly string[] {
  const parsed = JSON.parse(specRaw) as { requirements?: ReadonlyArray<{ id?: string }> };
  if (!Array.isArray(parsed.requirements)) return [];
  return parsed.requirements.map((r) => r.id ?? "").filter(Boolean);
}

function extractBindings(evRaw: string): readonly RequirementBinding[] {
  const parsed: unknown = JSON.parse(evRaw);
  if (Array.isArray(parsed)) return parsed as readonly RequirementBinding[];
  if (parsed && typeof parsed === "object" && "bindings" in parsed) {
    const b = (parsed as { bindings?: unknown }).bindings;
    return Array.isArray(b) ? (b as readonly RequirementBinding[]) : [];
  }
  return [];
}

function renderReport(report: SatisfixReport): string {
  const lines = [
    `satisfix: ${report.verdict} (${report.boundRequirements}/${report.totalRequirements} = ${report.coveragePct}%)`,
  ];
  if (report.unboundReqIds.length > 0) lines.push(`  unbound: ${report.unboundReqIds.join(", ")}`);
  if (report.failedReqIds.length > 0) lines.push(`  failed:  ${report.failedReqIds.join(", ")}`);
  for (const s of report.satisficingSignals)
    lines.push(`  ! [${s.rule}] line ${s.line}: ${s.snippet}`);
  return `${lines.join("\n")}\n`;
}

export async function runSatisfix(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SatisfixIO,
): Promise<number> {
  const opts = parseSatisfixArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub !== "verify" || !opts.specPath || !opts.evidencePath) {
    io.err(
      "Usage: shipwright satisfix verify --spec <spec.json> --evidence <ev.json> [--diff <patch>] [--json]\n",
    );
    return 1;
  }
  const specRaw = await ws.readText(opts.specPath);
  const evRaw = await ws.readText(opts.evidencePath);
  if (specRaw === null || evRaw === null) {
    io.err("Could not read --spec or --evidence file\n");
    return 1;
  }
  const diffRaw = opts.diffPath ? ((await ws.readText(opts.diffPath)) ?? "") : "";
  const report = evaluateSatisfix(extractReqIds(specRaw), extractBindings(evRaw), diffRaw);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderReport(report));
  return report.passed ? 0 : 2;
}
