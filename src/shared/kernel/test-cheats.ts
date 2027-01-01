// Jasmine's short names count only with a test's name behind them: `model.fit(x)` trains a model.
/**
 * What makes a test check less than it seems to. The audit of a finished change refuses it, and so must the
 * check of a new acceptance test: once that is locked nobody may repair it, and the run can only fail.
 */
const TEST_CHEAT_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  {
    label: "skipped test added",
    re: /\b(?:test|it|describe)\.skip\s*\(|\bx(?:it|describe)\s*\(\s*["'`]/,
  },
  {
    label: "ignored test annotation added",
    re: /@(?:Ignore|Disabled)\b|(?:pytest\.mark|@unittest)\.skip\b|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore\b/,
  },
  { label: "empty catch swallowing error in test", re: /catch\s*(?:\([^)]*\)\s*)?\{\s*\}/ },
  {
    label: "focused test added (other tests stop running)",
    re: /\b(?:test|it|describe)\.only\s*\(|\bf(?:it|describe)\s*\(\s*["'`]/,
  },
];

/** The cheats in the text of a test file, each by its label. */
export const testCheats = (text: string): readonly string[] =>
  TEST_CHEAT_PATTERNS.filter((cheat) => cheat.re.test(text)).map((cheat) => cheat.label);
