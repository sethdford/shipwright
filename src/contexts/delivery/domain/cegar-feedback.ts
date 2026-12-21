/**
 * Counterexample-Guided Autonomous Repair (CEGAR) directive builder (F1 pure domain).
 * Converts mechanical verification failures (PCC gates, Z3 counterexamples, spec unsat cores,
 * SatisFix shortcut findings, and Shadow Twin drifts) into structured repair directives for
 * the autonomous build loop.
 */

export interface CegarPccFailure {
  readonly id: string;
  readonly detail: string;
}

export interface CegarSatisficingFinding {
  readonly rule: string;
  readonly line: number;
  readonly snippet: string;
}

export interface CegarSignals {
  readonly pccFailedGates?: readonly CegarPccFailure[];
  readonly z3Counterexamples?: readonly string[];
  readonly specContradictions?: readonly string[];
  readonly satisficingFindings?: readonly CegarSatisficingFinding[];
  readonly shadowDrifts?: readonly string[];
  readonly autoSpecWitnesses?: readonly string[];
}

const MAX_ITEMS_PER_SECTION = 8;

function cap<T>(items: readonly T[] | undefined): readonly T[] {
  return (items ?? []).slice(0, MAX_ITEMS_PER_SECTION);
}

function trimSnippet(raw: string): string {
  const clean = raw
    .replace(/[\r\n\t]+/g, " ")
    .replaceAll("`", "'")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_.:/-]/g, "_").slice(0, 64) || "unknown";
}

function appendSection(out: string[], title: string, bullets: readonly string[]): void {
  if (bullets.length === 0) return;
  out.push(`### ${title}`);
  for (const b of bullets) out.push(`- ${b}`);
}

/** Builds a structured CEGAR repair directive from mechanical proof signals, or "" when clean. */
export function buildCegarRepairDirective(signals: CegarSignals): string {
  const pcc = cap(signals.pccFailedGates).map(
    (g) => `\`${sanitizeId(g.id)}\`: ${trimSnippet(g.detail)}`,
  );
  const z3 = cap(signals.z3Counterexamples).map((c) => trimSnippet(c));
  const spec = cap(signals.specContradictions).map(
    (id) =>
      `Contradicting requirement \`${sanitizeId(id)}\` (Z3 unsat core) — resolve before editing code`,
  );
  const sat = cap(signals.satisficingFindings).map(
    (f) =>
      `Line ${f.line} (\`${sanitizeId(f.rule)}\`): remove shortcut \`${trimSnippet(f.snippet)}\``,
  );
  const shadow = cap(signals.shadowDrifts).map((d) => trimSnippet(d));
  const autoSpec = cap(signals.autoSpecWitnesses).map((w) => trimSnippet(w));
  const total = pcc.length + z3.length + spec.length + sat.length + shadow.length + autoSpec.length;
  if (total === 0) return "";
  const lines: string[] = [
    "## CEGAR Repair Directives (Mechanical Proof Feedback)",
    "Resolve every mechanical proof violation below before finishing this build iteration:",
  ];
  appendSection(lines, "Failing PCC Gates", pcc);
  appendSection(lines, "Z3 Counterexamples", z3);
  appendSection(lines, "Formal Spec Contradictions", spec);
  appendSection(lines, "SatisFix Shortcut Violations", sat);
  appendSection(lines, "Shadow Twin Behavioral Drifts", shadow);
  appendSection(lines, "AutoSpec-Fix Counterexample Witnesses", autoSpec);
  return lines.join("\n");
}
