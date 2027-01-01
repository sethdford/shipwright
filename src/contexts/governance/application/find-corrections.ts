import type { AdapterError } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import { anyGlobMatches } from "../domain/glob";
import { correctionRule, replacementsIn, usesWord } from "../domain/mine-corrections";
import type { MinedRules } from "../domain/repo-rule";
import type { DocSource, RepoDocs, RepoHistory, ReviewCorrections } from "../ports";

export interface CorrectionPorts {
  readonly docs: RepoDocs;
  readonly history: RepoHistory;
  readonly reviews: ReviewCorrections;
}

/** The files on the rule's paths that use the word. The search by git ignores the case, so each is read. */
async function filesUsing(
  { docs, history }: CorrectionPorts,
  source: DocSource,
  word: string,
  glob: string,
): Promise<Result<readonly string[], AdapterError>> {
  const found = await history.filesWith(source, word.replace(/[.$]/g, "\\$&"));
  if (!found.ok) return found;
  const files: string[] = [];
  for (const path of found.value.filter((p) => anyGlobMatches([glob], [p]))) {
    const text = await docs.read(source, path);
    if (!text.ok) return text;
    if (usesWord(text.value, word)) files.push(path);
  }
  return ok(files);
}

/**
 * Turns what people corrected in reviews into rules that a later change is held against, each with the fix in its
 * message. No model is asked, and a rule means nothing until a person merges it (ADR-0107).
 */
export async function findCorrections(
  ports: CorrectionPorts,
  source: DocSource,
): Promise<Result<MinedRules, AdapterError>> {
  const corrections = await ports.reviews.corrections(source.root);
  if (!corrections.ok) return corrections;
  const mined = [];
  for (const r of replacementsIn(corrections.value)) {
    const old = await filesUsing(ports, source, r.old, r.appliesTo);
    if (!old.ok) return old;
    const better = await filesUsing(ports, source, r.better, r.appliesTo);
    if (!better.ok) return better;
    mined.push(correctionRule(r, { old: old.value, better: better.value }));
  }
  return ok({
    rules: mined.flatMap((m) => ("rule" in m ? [m.rule] : [])),
    refused: mined.flatMap((m) => ("refused" in m ? [m.refused] : [])),
  });
}
