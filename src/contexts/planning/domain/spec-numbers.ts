import { trimChars } from "../../../shared/kernel/text";

/** The numeric comparison that a requirement states in words or symbols. */
export type CompareOp = ">=" | "<=" | ">" | "<" | "=" | "!=";

export interface NumericConstraint {
  readonly variable: string;
  readonly op: CompareOp;
  readonly value: number;
}

/** A name for a solver variable: a letter first, then letters, digits and underscores. */
export function normalizeVarName(raw: string): string {
  const clean = trimChars(raw.toLowerCase().replace(/[^a-z0-9_]+/g, "_"), "_");
  return /^[a-z]/.test(clean) ? clean : `v_${clean || "x"}`;
}

const COPULA = "(?:(?:must|should|shall|may|will)\\s+)?(?:be\\s+|is\\s+)?";

const PHRASE_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly op: CompareOp }> = [
  {
    re: new RegExp(
      `\\b([a-z][a-z0-9_-]{1,30})\\s+${COPULA}(?:>=|at least|minimum(?: of)?|no less than)\\s*(-?\\d+)`,
      "i",
    ),
    op: ">=",
  },
  {
    re: new RegExp(
      `\\b([a-z][a-z0-9_-]{1,30})\\s+${COPULA}(?:<=|at most|maximum(?: of)?|no more than|under or equal)\\s*(-?\\d+)`,
      "i",
    ),
    op: "<=",
  },
  {
    re: new RegExp(
      `\\b([a-z][a-z0-9_-]{1,30})\\s+${COPULA}(?:>|greater than|more than|exceeds|above)\\s*(-?\\d+)`,
      "i",
    ),
    op: ">",
  },
  {
    re: new RegExp(
      `\\b([a-z][a-z0-9_-]{1,30})\\s+${COPULA}(?:<|less than|below|under)\\s*(-?\\d+)`,
      "i",
    ),
    op: "<",
  },
  {
    re: /\b([a-z][a-z0-9_-]{1,30})\s*(?:===?|equals?|must be|is)\s*(-?\d+)/i,
    op: "=",
  },
  {
    re: /\b([a-z][a-z0-9_-]{1,30})\s*(?:!==?|must not be|cannot be)\s*(-?\d+)/i,
    op: "!=",
  },
];

export function extractNumericConstraint(line: string): NumericConstraint | undefined {
  for (const { re, op } of PHRASE_PATTERNS) {
    const m = re.exec(line);
    if (m?.[1] && m[2]) {
      const value = Number.parseInt(m[2], 10);
      if (Number.isFinite(value)) {
        return { variable: normalizeVarName(m[1]), op, value };
      }
    }
  }
  return undefined;
}

const CONDITION = /\b(?:when|whenever|if|while|unless|until|once|given|where)\b[^,;.]*/gi;

export interface RequirementNumbers {
  readonly constraint?: NumericConstraint;
  /** The numbers say when the requirement applies ("reject when quantity > 10"), not what holds. */
  readonly conditional?: true;
}

/** What always holds comes first; a comparison inside a condition is kept, but marked as one. */
export function numbersOf(text: string): RequirementNumbers {
  const always = extractNumericConstraint(text.replace(CONDITION, " "));
  if (always) return { constraint: always };
  const constraint = extractNumericConstraint(text);
  return constraint ? { constraint, conditional: true } : {};
}
