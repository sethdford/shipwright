/**
 * F2 application handler for `shipwright spec faithfulness --file <spec.md> [--cases <cases.json>] [--json]`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  evaluateSpecFaithfulness,
  type FaithfulnessCase,
  type SpecFaithfulnessReport,
} from "../domain/spec-faithfulness";

export interface SpecFaithfulnessIO {
  out(text: string): void;
  err(text: string): void;
}

function renderFaithfulnessHuman(report: SpecFaithfulnessReport): string {
  const lines = [
    `spec faithfulness: ${report.verdict} (${report.passedCases}/${report.totalCases} = ${report.faithfulnessPct}%)`,
  ];
  for (const b of report.buckets) {
    lines.push(`  [${b.bucket}] ${b.passed}/${b.total} (${b.pct}%)`);
  }
  for (const f of report.failures) {
    lines.push(
      `  ! ${f.id} (${f.bucket}): ${f.description} — expected accept=${f.expectedAccept}, got ${f.actualAccept}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function parseCasesJson(raw: string): readonly FaithfulnessCase[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as readonly FaithfulnessCase[];
    if (parsed && typeof parsed === "object" && "cases" in parsed) {
      const c = (parsed as { cases?: unknown }).cases;
      return Array.isArray(c) ? (c as readonly FaithfulnessCase[]) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function runSpecFaithfulness(
  file: string,
  casesFile: string,
  outPath: string,
  json: boolean,
  ws: WorkspaceStore,
  io: SpecFaithfulnessIO,
): Promise<number> {
  if (!file) {
    io.err(
      "Usage: shipwright spec faithfulness --file <spec.md> [--cases <cases.json>] [--out <out.json>] [--json]\n",
    );
    return 1;
  }
  const md = await ws.readText(file);
  if (md === null) {
    io.err(`Spec file not found: ${file}\n`);
    return 1;
  }
  let customCases: readonly FaithfulnessCase[] | undefined;
  if (casesFile) {
    const rawCases = await ws.readText(casesFile);
    const parsed = rawCases ? parseCasesJson(rawCases) : null;
    if (!parsed) {
      io.err(`Invalid or unreadable --cases file: ${casesFile}\n`);
      return 1;
    }
    customCases = parsed;
  }
  const report = evaluateSpecFaithfulness(md, customCases, file);
  if (outPath) await ws.writeText(outPath, `${JSON.stringify(report, null, 2)}\n`);
  io.out(json ? `${JSON.stringify(report, null, 2)}\n` : renderFaithfulnessHuman(report));
  return report.verdict === "FAITHFUL" ? 0 : 2;
}
