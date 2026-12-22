/**
 * F2 application handler for `shipwright prove --polyglot <file>` and `--sarif <path>`
 * (`SpecGuard Pro` from `sethdford/ai-research`).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { FormalProofCertificate } from "../domain/formal-prover";
import {
  detectPolyglotLanguage,
  type PolyglotScanReport,
  parseBitVecMallocWitness,
  polyglotFindingsToSarifInputs,
  scanPolyglotSource,
  Z3_BITVEC64_MALLOC_SMT2,
} from "../domain/polyglot-specguard";
import { buildSarifLog, type SarifFindingInput } from "../domain/sarif";

export interface PolyglotProveIO {
  out(line: string): void;
  err(line: string): void;
}

async function synthesizeLiveMallocWitness(ws: WorkspaceStore): Promise<string | undefined> {
  const res = await ws
    .run(["z3", "-smt2", "-in"], { stdin: Z3_BITVEC64_MALLOC_SMT2, timeoutMs: 10_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return parseBitVecMallocWitness(res.stdout);
}

function renderPolyglotOutput(
  target: string,
  lang: string,
  report: PolyglotScanReport,
  json: boolean,
  io: PolyglotProveIO,
): void {
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return;
  }
  const verdict = report.totalFindings === 0 ? "CLEAN" : `${report.totalFindings} finding(s)`;
  io.out(`shipwright prove --polyglot ${target} (${lang}): ${verdict}`);
  for (const f of report.findings) {
    const w = f.z3Witness ? ` [${f.z3Witness}]` : "";
    io.out(`  ! [${f.ruleId}/${f.severity}] line ${f.line}: ${f.message}${w}`);
  }
}

/** Runs SpecGuard Pro polyglot scan (+ live Z3 BitVec64 witness for C) and optional SARIF 2.1.0 export. */
export async function handlePolyglotProveMode(
  target: string,
  sarifPath: string | undefined,
  json: boolean,
  ws: WorkspaceStore,
  io: PolyglotProveIO,
): Promise<number> {
  const src = await ws.readText(target);
  if (src === null) {
    io.err(`✗ Cannot read polyglot target: ${target}`);
    return 1;
  }
  const lang = detectPolyglotLanguage(target);
  if (!lang) {
    io.err(`✗ Unsupported polyglot extension (.rs, .c/.h/.cpp, .sol, .lean, .rt/.antt): ${target}`);
    return 1;
  }
  const needsBv = lang === "c" && /\bmalloc\s*\(\s*[A-Za-z_]\w*\s*\*\s*[A-Za-z_]\w*\s*\)/.test(src);
  const cMallocZ3Witness = needsBv ? await synthesizeLiveMallocWitness(ws) : undefined;
  const findings = scanPolyglotSource(target, src, { cMallocZ3Witness });
  const report: PolyglotScanReport = {
    schema: 1,
    filesScanned: 1,
    totalFindings: findings.length,
    findings,
  };
  if (sarifPath) {
    const sarif = buildSarifLog(
      "Shipwright SpecGuard Pro",
      polyglotFindingsToSarifInputs(findings),
    );
    await ws.writeText(sarifPath, `${JSON.stringify(sarif, null, 2)}\n`);
  }
  renderPolyglotOutput(target, lang, report, json, io);
  return findings.length === 0 ? 0 : 2;
}

/** Writes SARIF 2.1.0 for counterexample/unknown obligations in a formal proof certificate. */
export async function writeFormalCertSarif(
  cert: FormalProofCertificate,
  sarifPath: string,
  uri: string,
  ws: WorkspaceStore,
): Promise<void> {
  const inputs: SarifFindingInput[] = cert.obligations
    .filter((o) => o.status !== "proved")
    .map((o) => ({
      ruleId: o.id,
      level: o.status === "counterexample" ? "error" : "warning",
      message: o.counterexample
        ? `${o.name}: counterexample ${JSON.stringify(o.counterexample)}`
        : `${o.name}: solver verdict ${o.status}`,
      uri,
      line: 1,
    }));
  const sarif = buildSarifLog("Shipwright Z3 Prover", inputs);
  await ws.writeText(sarifPath, `${JSON.stringify(sarif, null, 2)}\n`);
}
