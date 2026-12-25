/**
 * What planning needs to know about an issue's size and risk. The application layer gets it from
 * the intelligence context (`assessIssue`); planning never sizes an issue itself (ADR-0069).
 */
export interface AssessedIssue {
  readonly kind: string;
  readonly points: number;
  readonly word: "trivial" | "simple" | "moderate" | "complex" | "epic";
  readonly effort: "xs" | "s" | "m" | "l" | "xl";
  readonly files: number;
  readonly risk: {
    readonly level: "low" | "medium" | "high" | "critical";
    readonly factors: readonly string[];
  };
  readonly route: { readonly template: string; readonly model: string };
}
