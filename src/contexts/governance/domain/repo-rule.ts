import { type GovernanceDoc, inForce, type RuleCheck } from "./doc";
import { anyGlobMatches } from "./glob";
import { holdsWord } from "./word";

/**
 * A rule that a repository follows, with what shows it (ADR-0101). It is a standard like any other once a person
 * merged it, and holds only while the text that shows it is still there.
 */
export interface RepoRule {
  readonly id: string;
  readonly title: string;
  /** One or two sentences for an agent. */
  readonly rule: string;
  readonly appliesTo: readonly string[];
  /** `<path> :: <text>`: the rule is held back when the file no longer holds the text. */
  readonly holdsWhile: readonly string[];
  readonly check: RuleCheck;
  readonly evidence: readonly string[];
  /** Where the repository did not follow it, so that a person can judge. */
  readonly exceptions: readonly string[];
}

/** Why a rule that looked likely is not proposed. */
export interface RefusedRule {
  readonly title: string;
  readonly why: string;
}

export interface MinedRules {
  readonly rules: readonly RepoRule[];
  readonly refused: readonly RefusedRule[];
}

/** One line without what would end a front-matter value or a code span. */
export const plainLine = (text: string, max = 160): string =>
  text.replace(/\s+/g, " ").replace(/`/g, "'").trim().slice(0, max).trim();

/** Quoted for the front matter, which knows no escapes; null when the text holds both kinds of quotes. */
function quoted(value: string): string | null {
  const mark = ['"', "'"].find((q) => !value.includes(q));
  return mark && !value.includes("\n") ? `${mark}${value}${mark}` : null;
}

function listOf(key: string, values: readonly string[]): readonly string[] {
  const items = values.flatMap((v) => quoted(v) ?? []);
  return items.length > 0 ? [`${key}:`, ...items.map((v) => `  - ${v}`)] : [];
}

/** The file that a person reviews and merges. */
export function renderRule(r: RepoRule): string {
  return [
    "---",
    `id: ${r.id}`,
    "status: accepted",
    ...listOf("applies_to", r.appliesTo),
    ...listOf("holds_while", r.holdsWhile),
    ...listOf("needs", r.check.needs ?? []),
    ...listOf("forbids", r.check.forbids ?? []),
    ...listOf("avoids", r.check.avoids ?? []),
    ...(r.check.generated ? ["generated: true"] : []),
    "---",
    "",
    `# ${r.title}`,
    "",
    r.rule,
    "",
    "## Evidence",
    "",
    ...r.evidence.map((e) => `- ${e}`),
    "",
    "## Exceptions found",
    "",
    ...(r.exceptions.length > 0 ? r.exceptions.map((e) => `- ${e}`) : ["None."]),
    "",
  ].join("\n");
}

export interface Change {
  readonly paths: readonly string[];
  /** The lines that the change adds, by path. */
  readonly added: ReadonlyMap<string, readonly string[]>;
}

/** Whether a line brings a module in, in Python or JavaScript. */
function isImport(line: string): boolean {
  const text = line.trim();
  if (/^(?:import|from)\b/.test(text) || text.includes("require(")) return true;
  return /^(?:export\b|\})/.test(text) && text.includes(" from ");
}

function imports(line: string, module: string): boolean {
  if (!isImport(line)) return false;
  const at = line.indexOf(module);
  if (at < 0) return false;
  const around = `${line[at - 1] ?? " "}${line[at + module.length] ?? " "}`;
  return !/[\w-]/.test(around);
}

/** The first line of `change` that imports what the rule forbids, or uses a name that it avoids, on its paths. */
function forbiddenLine(doc: GovernanceDoc, change: Change): string | null {
  for (const path of change.paths.filter((p) => governs(doc, p))) {
    for (const line of change.added.get(path) ?? []) {
      const module = (doc.check?.forbids ?? []).find((m) => imports(line, m));
      if (module) return `${path} imports ${module}`;
      const name = (doc.check?.avoids ?? []).find((n) => holdsWord(line, n));
      if (name) return `${path} uses ${name}`;
    }
  }
  return null;
}

const governs = (doc: GovernanceDoc, path: string): boolean =>
  doc.appliesTo.length === 0 || anyGlobMatches(doc.appliesTo, [path]);

/** What in `change` breaks `doc`, or null. Only rules with a check can say so. */
export function breakOf(doc: GovernanceDoc, change: Change): string | null {
  const touched = change.paths.filter((p) => governs(doc, p));
  if (!doc.check || touched.length === 0) return null;
  const { needs = [], generated } = doc.check;
  if (needs.length > 0 && !anyGlobMatches(needs, change.paths)) {
    return `it changes ${touched[0]} and nothing in ${needs.join(" or ")}`;
  }
  if (generated && touched.length === change.paths.length) {
    return `it changes ${touched[0]}, which is generated, and not what it is made from`;
  }
  return forbiddenLine(doc, change);
}

/** Each rule in force that `change` breaks: what the rule says, and where. */
export const brokenRules = (docs: readonly GovernanceDoc[], change: Change): readonly string[] =>
  docs.filter(inForce).flatMap((doc) => {
    const why = breakOf(doc, change);
    return why ? [`${doc.id} (${doc.path}): ${why}. ${doc.text}`] : [];
  });

/** The added lines of a unified diff, by path. */
export function addedLines(diff: string): Change["added"] {
  const added = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of diff.split("\n")) {
    const path = /^\+\+\+ b\/(.*)$/.exec(line)?.[1];
    if (path !== undefined) {
      current = [];
      added.set(path, current);
    } else if (line.startsWith("+") && !line.startsWith("+++ ")) current.push(line.slice(1));
  }
  return added;
}
