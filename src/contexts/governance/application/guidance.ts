import { byCodeUnit } from "../../../shared/kernel/order";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { DOC_KINDS, DOC_ROOTS, docKindOf, type GovernanceDoc, parseDoc } from "../domain/doc";
import { type Lesson, type LessonContext, parseLesson, selectLessons } from "../domain/lesson";
import type { DocSource, RepoDocs } from "../ports";

export interface Guidance {
  readonly docs: readonly GovernanceDoc[];
  readonly lessons: readonly Lesson[];
}

const MAX_FILES = 200;

/** A found rule goes out of force by itself as soon as what showed it is gone. */
async function heldBack(
  repo: RepoDocs,
  source: DocSource,
  doc: GovernanceDoc,
): Promise<GovernanceDoc> {
  for (const held of doc.holdsWhile ?? []) {
    const at = held.indexOf(" ::");
    const path = held.slice(0, at);
    const text = held.slice(at + 3).trim();
    const there = path.endsWith("/")
      ? await repo.list(source, [path])
      : await repo.read(source, path);
    const holds =
      there.ok &&
      (typeof there.value === "string" ? there.value.includes(text) : there.value.length > 0);
    if (!holds) return { ...doc, status: "stale" };
  }
  return doc;
}

/**
 * Reads every governance document and lesson from the source. Fails closed: a file that is listed but cannot be
 * read is an error, never a silently shorter brief. At most 200 files are read; the rest are ignored in path order.
 */
export async function loadGuidance(
  repo: RepoDocs,
  source: DocSource,
): Promise<Result<Guidance, AdapterError>> {
  const roots = DOC_KINDS.flatMap((k) => DOC_ROOTS[k]);
  const listed = await repo.list(source, roots);
  if (!listed.ok) return listed;
  const paths = [...listed.value]
    .filter((p) => docKindOf(p) !== null)
    .sort(byCodeUnit)
    .slice(0, MAX_FILES);
  const docs: GovernanceDoc[] = [];
  const lessons: Lesson[] = [];
  for (const path of paths) {
    const kind = docKindOf(path);
    const raw = await repo.read(source, path);
    if (!raw.ok) return err({ kind: raw.error.kind, message: `${path}: ${raw.error.message}` });
    if (kind === "lesson") lessons.push(parseLesson(path, raw.value));
    else if (kind !== null)
      docs.push(await heldBack(repo, source, parseDoc(kind, path, raw.value)));
  }
  return ok({ docs, lessons });
}

export interface BriefOptions {
  readonly lessons: boolean;
  readonly governance: boolean;
  readonly context: LessonContext;
  /** Proposed lesson ids to include for a trial arm (SHIPWRIGHT_LESSONS_TRIAL). */
  readonly trial?: readonly string[];
}

/** What goes into a prompt: the documents in force (when governance is on) and the lessons that fit (when on). */
export function briefInputs(g: Guidance, opts: BriefOptions) {
  return {
    docs: opts.governance ? g.docs : [],
    lessons: opts.lessons
      ? selectLessons(g.lessons, opts.context, undefined, opts.trial ?? [])
      : [],
  };
}
