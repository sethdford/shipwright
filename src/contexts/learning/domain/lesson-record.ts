/**
 * Reads lesson records that come back from a file (ADR-0096). A file can be edited by anyone who can
 * write to the state branch, so each record is rebuilt from the fields it must have, and its text is
 * screened again before a later prompt can hold it. A record that does not fit is null.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { AttemptEnd, LessonRecord } from "./run-lessons";

type Fields = Readonly<Record<string, unknown>>;
type Screen = (text: string) => string | null;

const MAX_TEXT = 2000;
const MAX_ITEMS = 20;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_TEXT;
const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isTextList = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.length <= MAX_ITEMS && v.every(isText);
const isWord = (v: unknown): v is string => typeof v === "string" && /^[\w.:-]{1,100}$/.test(v);

function safe(v: unknown, screen: Screen): string | null {
  return isText(v) ? screen(v) : null;
}

function safeList(v: unknown, screen: Screen): readonly string[] | null {
  if (!isTextList(v)) return null;
  const kept = v.map(screen);
  return kept.every((s) => s !== null) ? kept : null;
}

type Body<K extends LessonRecord["kind"]> = Omit<
  Extract<LessonRecord, { readonly kind: K }>,
  "repo" | "runId" | "at"
>;
type AnyBody = { [K in LessonRecord["kind"]]: Body<K> }[LessonRecord["kind"]];

function repair(r: Fields, screen: Screen): Body<"repair"> | null {
  const { signature, stage } = r;
  const [symptom, fix, files] = [
    safe(r.symptom, screen),
    safe(r.fix, screen),
    safeList(r.files, screen),
  ];
  if (!isWord(signature) || !isWord(stage) || !symptom || !fix || !files) return null;
  return { kind: "repair", stage, signature, symptom, fix, files };
}

function failure(r: Fields, screen: Screen): Body<"failure"> | null {
  if (!isWord(r.signature)) return null;
  const symptom = safe(r.symptom, screen);
  return {
    kind: "failure",
    signature: r.signature,
    ...(symptom ? { symptom } : {}),
    ...(isWord(r.stage) ? { stage: r.stage } : {}),
  };
}

function attemptEnd(raw: unknown, screen: Screen): Omit<AttemptEnd, "issue"> | null {
  if (!isFields(raw) || !isWord(raw.stage)) return null;
  const error = safe(raw.error, screen);
  if (!error) return null;
  const [tried, files] = [safe(raw.tried, screen), safeList(raw.files, screen)];
  return { stage: raw.stage, error, ...(tried ? { tried, files: files ?? [] } : {}) };
}

function attempt(r: Fields, screen: Screen): Body<"attempt"> | null {
  if (!isWord(r.issue)) return null;
  // Without its failure the record would say that the run succeeded.
  if (r.failure === undefined) return { kind: "attempt", issue: r.issue };
  const end = attemptEnd(r.failure, screen);
  return end && { kind: "attempt", issue: r.issue, failure: end };
}

function bodyOf(r: Fields, screen: Screen): AnyBody | null {
  switch (r.kind) {
    case "repair":
      return repair(r, screen);
    case "failure":
      return failure(r, screen);
    case "attempt":
      return attempt(r, screen);
    case "offer": {
      const { shown, signatures } = r;
      if (typeof shown !== "boolean" || !isTextList(signatures)) return null;
      return signatures.every(isWord) ? { kind: "offer", shown, signatures } : null;
    }
    case "result": {
      const { success, repairs, costUsd } = r;
      if (typeof success !== "boolean" || !isAmount(repairs) || !isAmount(costUsd)) return null;
      return { kind: "result", success, repairs, costUsd };
    }
    default:
      return null;
  }
}

/** The record, when it belongs to `repo` and every field of it is what a run writes. */
function readLessonRecord(raw: unknown, repo: string, screen: Screen): LessonRecord | null {
  if (!isFields(raw) || raw.repo !== repo || !isWord(raw.runId)) return null;
  if (typeof raw.at !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(raw.at)) return null;
  const body = bodyOf(raw, screen);
  return body && { repo, runId: raw.runId, at: raw.at, ...body };
}

/** Records from several machines arrive file by file; lessons are folded in the order of time. */
export const inOrderOfTime = (records: readonly LessonRecord[]): readonly LessonRecord[] =>
  [...records].sort((a, b) => byCodeUnit(a.at, b.at));

/** Two copies of one record are equal here, in whatever order their fields were written. */
const lessonRecordKey = (r: LessonRecord): string =>
  JSON.stringify(r, (_, v: unknown) =>
    isFields(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => byCodeUnit(a, b))) : v,
  );

export interface LessonFile {
  readonly name: string;
  readonly text: string;
}

const plainName = (text: string): string => text.replace(/[^\w.-]/g, "_").replace(/^\.+/, "_");

/** The folder of a repository's lessons; a name can't point outside the folder around it. */
export const lessonFolder = (repo: string): string => plainName(repo.replaceAll("/", "__"));

/** One file for each run: runs at the same time write different files, so nothing is merged. */
export function toLessonFiles(records: readonly LessonRecord[]): readonly LessonFile[] {
  const byRun = new Map<string, string>();
  for (const r of records) {
    byRun.set(r.runId, `${byRun.get(r.runId) ?? ""}${lessonRecordKey(r)}\n`);
  }
  return [...byRun].map(([runId, text]) => ({ name: `${plainName(runId)}.jsonl`, text }));
}

function parsed(line: string, repo: string, screen: Screen): LessonRecord | null {
  try {
    return readLessonRecord(JSON.parse(line), repo, screen);
  } catch {
    return null;
  }
}

/** The records in `texts` that `known` lacks, in order, and how many lines no run writes. */
export function fromLessonFiles(
  texts: readonly string[],
  repo: string,
  known: readonly LessonRecord[],
  screen: Screen,
): { readonly records: readonly LessonRecord[]; readonly refused: number } {
  const seen = new Set(known.map(lessonRecordKey));
  const fresh: LessonRecord[] = [];
  let refused = 0;
  for (const line of texts.flatMap((t) => t.split("\n")).filter((l) => l.trim() !== "")) {
    const record = parsed(line, repo, screen);
    if (!record) refused += 1;
    else if (!seen.has(lessonRecordKey(record))) {
      seen.add(lessonRecordKey(record));
      fresh.push(record);
    }
  }
  return { records: inOrderOfTime(fresh), refused };
}
