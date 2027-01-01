/** What an engineer leaves behind by accident and no finished change holds. Each finding stops the change. */
import { isTestPath } from "../../../shared/kernel/test-path";
import type { DiffFile } from "./test-gaming";

const PROSE = /\.(?:mdx?|rst|txt|adoc)$/i;
const MERGE_BACKUP = /\.(?:orig|rej)$/;
/** Cargo's insta writes one beside each snapshot that nobody has accepted or refused yet. */
const PENDING_SNAPSHOT = /\.(?:snap\.new|pending-snap)$/;
const BREAKPOINTS: readonly (readonly [RegExp, RegExp])[] = [
  [/\.(?:[cm]?[jt]sx?|vue|svelte)$/, /^debugger;?$/],
  [/\.py$/, /^(?:breakpoint\(\)$|import i?pdb\b)/],
  [/\.rs$/, /\bdbg!\(/],
  [/\.go$/, /^runtime\.Breakpoint\(\)$/],
  [/\.rb$/, /^(?:binding\.(?:pry|irb)|byebug)$/],
];

/** Both ends, because seven equal signs also underline a heading. */
const holdsConflict = (added: readonly string[]): boolean =>
  added.some((l) => /^<{7}(?: |$)/.test(l)) && added.some((l) => /^>{7}(?: |$)/.test(l));

/** Tests and prose may show such things on purpose. */
export function leftoverFindings({ path, added }: DiffFile): string[] {
  if (added.length > 0 && PENDING_SNAPSHOT.test(path))
    return [`a snapshot that nobody accepted added: ${path}`];
  if (added.length === 0 || isTestPath(path) || PROSE.test(path)) return [];
  const findings: string[] = [];
  if (holdsConflict(added)) findings.push(`conflict markers left in ${path}`);
  if (MERGE_BACKUP.test(path)) findings.push(`a merge tool's leftover file added: ${path}`);
  if (BREAKPOINTS.some(([file, stop]) => file.test(path) && added.some((l) => stop.test(l.trim()))))
    findings.push(`a debugger breakpoint left in ${path}`);
  return findings;
}
