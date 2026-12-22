/** Scores a pull request against a maintainer's past review signals (ToM-SWE). Pure domain (F1). */
export type NamingStyle = "camel" | "snake" | "kebab";

export interface MaintainerReviewSignal {
  readonly prId: string;
  readonly acceptedNamingStyle: NamingStyle;
  readonly maxPreferredDiffLines: number;
  readonly requiresAdrOnArchChange: boolean;
  readonly rejectedPatterns: readonly string[];
}

export interface MaintainerProfile {
  readonly schema: 1;
  readonly repo: string;
  readonly sampleSize: number;
  readonly preferredNamingStyle: NamingStyle;
  readonly maxPreferredDiffLines: number;
  readonly requiresAdrOnArchChange: boolean;
  readonly rejectedPatterns: readonly string[];
}

export interface CandidatePrTasteInput {
  readonly diffLines: number;
  readonly namingStyle: NamingStyle;
  readonly touchesArchitecture: boolean;
  readonly includesAdr: boolean;
  readonly detectedPatterns: readonly string[];
}

export type TasteViolationCode =
  "diff_too_large" | "naming_style_mismatch" | "missing_adr" | "rejected_pattern_present";

export interface TasteAlignmentResult {
  readonly score: number; // 0..100
  readonly aligned: boolean;
  readonly violations: readonly TasteViolationCode[];
  readonly notes: readonly string[];
}

function majorityNamingStyle(signals: readonly MaintainerReviewSignal[]): NamingStyle {
  const counts: Record<NamingStyle, number> = { camel: 0, snake: 0, kebab: 0 };
  for (const s of signals) counts[s.acceptedNamingStyle] += 1;
  if (counts.snake > counts.camel && counts.snake >= counts.kebab) return "snake";
  if (counts.kebab > counts.camel && counts.kebab > counts.snake) return "kebab";
  return "camel";
}

/** Synthesizes a silent maintainer mental model from historical merged/rejected PR signals. */
export function buildMaintainerProfile(
  repo: string,
  signals: readonly MaintainerReviewSignal[],
): MaintainerProfile {
  if (signals.length === 0) {
    return {
      schema: 1,
      repo,
      sampleSize: 0,
      preferredNamingStyle: "camel",
      maxPreferredDiffLines: 300,
      requiresAdrOnArchChange: true,
      rejectedPatterns: [],
    };
  }
  const sortedDiffs = signals.map((s) => s.maxPreferredDiffLines).sort((a, b) => a - b);
  const medianDiff = sortedDiffs[Math.floor(sortedDiffs.length / 2)] ?? 300;
  const adrVotes = signals.filter((s) => s.requiresAdrOnArchChange).length;
  const patternCounts = new Map<string, number>();
  for (const s of signals) {
    for (const p of s.rejectedPatterns) {
      patternCounts.set(p, (patternCounts.get(p) ?? 0) + 1);
    }
  }
  const rejectedPatterns = Array.from(patternCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([pattern]) => pattern);

  return {
    schema: 1,
    repo,
    sampleSize: signals.length,
    preferredNamingStyle: majorityNamingStyle(signals),
    maxPreferredDiffLines: medianDiff,
    requiresAdrOnArchChange: adrVotes * 2 >= signals.length,
    rejectedPatterns,
  };
}

interface TasteCheck {
  readonly ok: boolean;
  readonly code: TasteViolationCode;
  readonly penalty: number;
  readonly note: string;
}

function evaluateTasteChecks(
  profile: MaintainerProfile,
  candidate: CandidatePrTasteInput,
): readonly TasteCheck[] {
  const rejectedSet = new Set(profile.rejectedPatterns);
  const matched = candidate.detectedPatterns.filter((p) => rejectedSet.has(p));
  return [
    {
      ok: candidate.diffLines <= profile.maxPreferredDiffLines,
      code: "diff_too_large",
      penalty: 25,
      note: `Diff ${candidate.diffLines} LOC exceeds preferred ${profile.maxPreferredDiffLines} LOC`,
    },
    {
      ok: candidate.namingStyle === profile.preferredNamingStyle,
      code: "naming_style_mismatch",
      penalty: 15,
      note: `Naming '${candidate.namingStyle}' differs from '${profile.preferredNamingStyle}'`,
    },
    {
      ok: !(
        profile.requiresAdrOnArchChange &&
        candidate.touchesArchitecture &&
        !candidate.includesAdr
      ),
      code: "missing_adr",
      penalty: 30,
      note: "Architectural change is missing an ADR record",
    },
    {
      ok: matched.length === 0,
      code: "rejected_pattern_present",
      penalty: Math.min(40, matched.length * 20),
      note: `Contains maintainer-rejected pattern(s): ${matched.join(", ")}`,
    },
  ];
}

/** Scores a candidate PR (0..100) against the inferred maintainer mental model without nagging humans. */
export function scorePrTasteAlignment(
  profile: MaintainerProfile,
  candidate: CandidatePrTasteInput,
): TasteAlignmentResult {
  const failed = evaluateTasteChecks(profile, candidate).filter((c) => !c.ok);
  const score = Math.max(0, 100 - failed.reduce((acc, c) => acc + c.penalty, 0));
  return {
    score,
    aligned: failed.length === 0 && score >= 80,
    violations: failed.map((c) => c.code),
    notes: failed.map((c) => c.note),
  };
}
