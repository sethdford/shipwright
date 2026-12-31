/** The small wrong version of one line of code, for mutation tests (ADR-0047). */

export type MutationOperator =
  | "equality"
  | "relational"
  | "logical"
  | "boolean"
  | "arithmetic"
  | "condition"
  | "string"
  | "regex";

export interface LineMutant {
  readonly operator: MutationOperator;
  readonly originalLine: string;
  readonly mutatedLine: string;
  readonly description: string;
}

interface MutationRule {
  readonly operator: MutationOperator;
  readonly pattern: RegExp;
  readonly replace: string;
  readonly label: string;
  /** Matched against the whole line, not the code with its strings blanked. Anchored to the start. */
  readonly raw?: true;
}

const MUTATION_RULES: readonly MutationRule[] = [
  { operator: "equality", pattern: /===/, replace: "!==", label: "flip === to !==" },
  { operator: "equality", pattern: /!==/, replace: "===", label: "flip !== to ===" },
  { operator: "relational", pattern: />=/, replace: ">", label: "tighten >= to >" },
  { operator: "relational", pattern: /<=/, replace: "<", label: "tighten <= to <" },
  { operator: "relational", pattern: / > /, replace: " >= ", label: "loosen > to >=" },
  { operator: "relational", pattern: / < /, replace: " <= ", label: "loosen < to <=" },
  { operator: "logical", pattern: /&&/, replace: "||", label: "flip && to ||" },
  { operator: "logical", pattern: /\|\|/, replace: "&&", label: "flip || to &&" },
  { operator: "boolean", pattern: /\btrue\b/, replace: "false", label: "flip true to false" },
  { operator: "boolean", pattern: /\bfalse\b/, replace: "true", label: "flip false to true" },
  { operator: "arithmetic", pattern: / \+ /, replace: " - ", label: "flip + to -" },
  { operator: "arithmetic", pattern: / - /, replace: " + ", label: "flip - to +" },
  // A change of plain checks and returned texts had nothing above to mutate, so it had no score and
  // always waited for a person (#9230). Both rules are anchored at the line start: never in a string.
  {
    operator: "condition",
    pattern: /^(\s*(?:\}\s*else\s+)?(?:if|while)\s*\()/,
    replace: "$1!",
    label: "negate the condition",
    raw: true,
  },
  {
    operator: "string",
    pattern: /^(\s*return\s+)(["'`])(?:\\.|(?!\2).)+\2/,
    replace: '$1""',
    label: "return an empty text",
    raw: true,
  },
];

const SKIP_LINE_RE =
  /^\s*(?:$|\/\/|\/\*|\*|#|import\b|export\s+type\b|interface\b|type\s+\w+\s*=|console\.)/;

function isSafeMutationLine(line: string): boolean {
  if (SKIP_LINE_RE.test(line)) return false;
  if (/^\s*readonly\s+\w+\??:/.test(line)) return false;
  return true;
}

/** What comes before a regular expression, and before no division or comment. */
const REGEX_START = /(?:[=(,:[]|\breturn) ?\/(?![*/])/;

/** The first regular expression of a line, without its slashes. */
function regexBody(line: string): string | null {
  const start = REGEX_START.exec(line);
  if (!start) return null;
  const from = start.index + start[0].length;
  let inClass = false;
  for (let i = from; i < line.length; i++) {
    const char = line[i];
    if (char === "\\") i++;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) return line.slice(from, i);
  }
  return null;
}

/** Small changes of what an expression matches. The first one that fits is made. */
const REGEX_CHANGES: readonly (readonly [RegExp, string, string])[] = [
  [/(?<=^|[(|:])[\w-]+\|/, "", "drop a choice from the expression"],
  [/^\^/, "", "match in the middle of the text too"],
  [/(?<!\\)\$$/, "", "ignore what follows the match"],
  [/(?<!\\)\+/, "*", "match nothing where the expression wants something"],
];

/** A change of only an expression had nothing to mutate and always waited for a person (#9452). */
function mutateRegex(line: string): LineMutant | null {
  const body = regexBody(line);
  if (!body) return null;
  for (const [pattern, replace, description] of REGEX_CHANGES) {
    const changed: string = body.replace(pattern, replace);
    if (changed === body || changed === "") continue;
    const mutatedLine = line.replace(`/${body}/`, () => `/${changed}/`);
    return { operator: "regex", originalLine: line, mutatedLine, description };
  }
  return null;
}

/** The first rule that changes the code of a line, with the changed line. */
export function mutateLine(line: string): LineMutant | null {
  if (!isSafeMutationLine(line)) return null;
  // Comments and quoted strings do not count: only an operator in the code makes a mutant.
  const [codeOnly = ""] = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').split("//", 1);
  for (const rule of MUTATION_RULES) {
    const target = rule.raw ? line : codeOnly;
    const mutatedLine = rule.pattern.test(target) ? line.replace(rule.pattern, rule.replace) : line;
    if (mutatedLine === line) continue;
    return {
      operator: rule.operator,
      originalLine: line,
      mutatedLine,
      description: rule.label,
    };
  }
  return mutateRegex(line);
}
