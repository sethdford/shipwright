import type { PatchFile } from "../../contexts/delivery";
import { patchMayLand } from "../../shared/kernel/verified-core";

/**
 * Bash, with patch-handoff.sh loaded: writes the patch of `$1` against commit `$2` of `$3` to `$4`,
 * and prints what the decision needs: four lines, then one line for each changed file.
 */
export const EXPORT_AND_JUDGE = [
  'handoff_export "$1" "$2" "$3" "$4"',
  'if [[ ! -s "$4" ]]; then echo EMPTY; exit 0; fi',
  'head=$(_handoff_in "$3" rev-parse HEAD)',
  'dirty=$(_handoff_in "$3" status --porcelain --untracked-files=no)',
  'why=$(handoff_judge "$4") || why="$why;refused by the judge"',
  'stats=$(_handoff_stats "$4")',
  'echo "$head"; echo "$dirty" | tr "\\n" ";"; echo; echo "$why" | tr "\\n" ";"; echo',
  'printf "%s\\n" "$HANDOFF_MAX_FILES $HANDOFF_MAX_ADDED $HANDOFF_MAX_DELETED" "$stats"',
].join("\n");

/** The items of a line that `tr` made of several: "a;b;" is a and b. */
const items = (line: string): readonly string[] => line.split(";").filter(Boolean);

const lines = (stats: readonly string[], column: 0 | 1): number =>
  stats.reduce((sum, line) => sum + (Number.parseInt(line.split("\t")[column] ?? "", 10) || 0), 0);

const count = (n: string | undefined): number | null => (/^\d+$/.test(n ?? "") ? Number(n) : null);

/** The files of the patch: the lines after the first four, `added<TAB>deleted<TAB>path`. */
export const patchFiles = (facts: string): readonly PatchFile[] =>
  facts
    .split("\n")
    .slice(4)
    .filter(Boolean)
    .map((line) => {
      const [added, deleted, ...path] = line.split("\t");
      return { path: path.join("\t"), added: count(added), deleted: count(deleted) };
    });

/**
 * Why a judged patch may not enter the trusted checkout, or null when it may. The decision is the
 * proved one (ADR-0046). `handoff_apply` checks again right before it applies.
 */
export function refusePatch(facts: string, baseSha: string): string | null {
  const [head = "", dirty = "", why = "", budgets = "", ...rest] = facts.split("\n");
  const [maxFiles = Number.NaN, maxAdded = Number.NaN, maxDeleted = Number.NaN] = budgets
    .split(" ")
    .map(Number);
  const stats = rest.filter(Boolean);
  const may = patchMayLand(
    head === baseSha,
    items(dirty).length === 0,
    items(why).length,
    stats.length,
    maxFiles,
    lines(stats, 0),
    maxAdded,
    lines(stats, 1),
    maxDeleted,
  );
  if (may) return null;
  if (head !== baseSha) return `trusted checkout is at ${head}, not the base ${baseSha}`;
  if (items(dirty).length > 0) return `trusted checkout has uncommitted changes: ${dirty}`;
  return `patch refused: ${items(why).join("; ") || "it does not fit the budgets"}`;
}
