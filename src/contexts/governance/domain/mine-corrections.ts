import type { Mined } from "./mine-rules";
import { plainLine } from "./repo-rule";
import { holdsWord, wordsOf } from "./word";

/** A line that a person corrected in a review, by writing what it should be (ADR-0107). */
export interface Correction {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  /** What the person wrote around it. */
  readonly said: string;
  readonly url: string;
}

/** One word that a person replaced by another, with everyone who said so. */
export interface Replacement {
  readonly old: string;
  readonly better: string;
  readonly appliesTo: string;
  readonly corrections: readonly Correction[];
}

/** Shorter names are mostly variables, which say nothing about the rest of the repository. */
const MIN_WORD = 4;
/** So many files have to use the better word: then it is the repository's way, and not a new name for one thing. */
const MIN_USES = 2;

const only = <T>(items: readonly T[]): T | null => (items.length === 1 ? (items[0] ?? null) : null);

/** The files of this kind in the same top folder. */
function globOf(path: string): string {
  const ending = /\.[^./]+$/.exec(path)?.[0] ?? "";
  const slash = path.indexOf("/");
  return slash < 0 ? `*${ending}` : `${path.slice(0, slash)}/**/*${ending}`;
}

/** The one word that gave way to one other word. More than that is a rewrite, and no program can say what it means. */
function replaced({ before, after }: Correction): readonly [string, string] | null {
  const [was, is] = [wordsOf(before), wordsOf(after)];
  const old = only([...was].filter((w) => !is.has(w)));
  const better = only([...is].filter((w) => !was.has(w)));
  if (!old || !better || Math.min(old.length, better.length) < MIN_WORD) return null;
  return [old, better];
}

/** The same correction by several people, or in several places, is one rule with more evidence. */
export function replacementsIn(corrections: readonly Correction[]): readonly Replacement[] {
  const found = new Map<string, Replacement>();
  for (const c of corrections) {
    const [old, better] = replaced(c) ?? [];
    if (!old || !better) continue;
    const appliesTo = globOf(c.path);
    const key = [old, better, appliesTo].join("\n");
    const known = found.get(key)?.corrections ?? [];
    found.set(key, { old, better, appliesTo, corrections: [...known, c] });
  }
  return [...found.values()];
}

export interface Uses {
  readonly old: readonly string[];
  readonly better: readonly string[];
}

/** A rule only where the base already does it the better way, and nowhere the old one. */
export function correctionRule(r: Replacement, uses: Uses): Mined {
  const title = `Write ${r.better} and not ${r.old}`;
  const [inUse = ""] = uses.better;
  if (uses.old.length > 0) {
    const why = `${uses.old.length} files still use it, for example ${uses.old[0]}`;
    return { refused: { title, why } };
  }
  if (uses.better.length < MIN_USES) {
    const why = `only ${uses.better.length} files use ${r.better}, so it may be a name for one thing`;
    return { refused: { title, why } };
  }
  const example = r.corrections[0]?.after ?? "";
  const rule = {
    id: `rule-not-${r.old.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title,
    rule: `Use \`${r.better}\` instead of \`${r.old}\`, as in \`${plainLine(example)}\`.`,
    appliesTo: [r.appliesTo],
    holdsWhile: [`${inUse} :: ${r.better}`],
    check: { avoids: [r.old] },
    evidence: r.corrections.map((c) => `${c.url}: "${plainLine(c.said || c.after)}"`),
    exceptions: [],
  };
  return { rule };
}

/** Whether a text on the rule's paths uses the word, in this spelling. */
export const usesWord = (text: string, word: string): boolean =>
  text.split("\n").some((line) => holdsWord(line, word));
