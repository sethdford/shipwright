/** Turns the failed checks of an earlier attempt into repair instructions for the next build (F2). */
import { scanSatisficingSignals } from "../../quality";
import { buildCegarRepairDirective, type CegarPccFailure } from "../domain/cegar-feedback";
import { tryJsonObject } from "./pipeline-stage-pcc";

function extractPccFailures(raw?: Record<string, unknown>): readonly CegarPccFailure[] {
  const gates = Array.isArray(raw?.gates) ? raw.gates : [];
  const out: CegarPccFailure[] = [];
  for (const g of gates) {
    if (!g || typeof g !== "object") continue;
    const rec = g as Record<string, unknown>;
    if (rec.passed === false && typeof rec.id === "string") {
      out.push({ id: rec.id, detail: typeof rec.detail === "string" ? rec.detail : "gate failed" });
    }
  }
  return out;
}

function itemsFor(raw: Record<string, unknown> | undefined) {
  if (Array.isArray(raw?.theorems)) return raw.theorems;
  if (Array.isArray(raw?.results)) return raw.results;
  return [];
}

function extractZ3Counterexamples(raw?: Record<string, unknown>): readonly string[] {
  const items = itemsFor(raw);
  const out: string[] = [];
  for (const t of items) {
    if (!t || typeof t !== "object") continue;
    const rec = t as Record<string, unknown>;
    if (rec.status === "counterexample" || rec.verdict === "counterexample") {
      const id = typeof rec.id === "string" ? rec.id : "theorem";
      const detail = typeof rec.counterexample === "string" ? rec.counterexample : "counterexample";
      out.push(`${id}: ${detail}`);
    }
  }
  return out;
}

function extractShadowDrifts(raw?: Record<string, unknown>): readonly string[] {
  if (Array.isArray(raw?.drifts)) {
    return raw.drifts.map((d) => (typeof d === "string" ? d : JSON.stringify(d)));
  }
  const unexpected = typeof raw?.unexpectedDrifts === "number" ? raw.unexpectedDrifts : 0;
  return unexpected > 0
    ? [`${unexpected} unexpected Shadow Twin behavioral drift(s) detected during replay`]
    : [];
}

/** Loads prior mechanical proof artifacts + live SatisFix diff scan into a CEGAR repair prompt. */
export async function loadCegarRepairDirective(
  artDir: string,
  diff: string,
  read: (path: string) => Promise<{ readonly ok: boolean; readonly value?: string }>,
): Promise<string> {
  const [pccRes, proofRes, specRes, shadowRes] = await Promise.all([
    read(`${artDir}/pcc-report.json`),
    read(`${artDir}/formal-proof.json`),
    read(`${artDir}/spec-report.json`),
    read(`${artDir}/shadow-report.json`),
  ]);
  const pccJson = tryJsonObject(pccRes.ok ? pccRes.value : undefined);
  const proofJson = tryJsonObject(proofRes.ok ? proofRes.value : undefined);
  const specJson = tryJsonObject(specRes.ok ? specRes.value : undefined);
  const shadowJson = tryJsonObject(shadowRes.ok ? shadowRes.value : undefined);
  const specContradictions =
    specJson?.satisfiable === false && Array.isArray(specJson.contradictingReqIds)
      ? specJson.contradictingReqIds.filter((x): x is string => typeof x === "string")
      : [];
  return buildCegarRepairDirective({
    pccFailedGates: extractPccFailures(pccJson),
    z3Counterexamples: extractZ3Counterexamples(proofJson),
    specContradictions,
    satisficingFindings: diff.trim() ? scanSatisficingSignals(diff) : [],
    shadowDrifts: extractShadowDrifts(shadowJson),
  });
}
