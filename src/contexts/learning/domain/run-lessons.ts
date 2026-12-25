/**
 * Lessons from shipwright's own runs (ADR-0048). A lesson is kept only when a check that failed
 * passed after an edit, so each one pairs a real failure with a change that really fixed it. A
 * failure nobody fixed is not a lesson. Pure: the log of records is read and written by an adapter.
 */
import { fnv1a } from "../../../shared/kernel/fnv";
import { normalizeErrorLine } from "./fingerprint";

interface RecordBase {
  /** The repository the run worked on; lessons are never shared between repositories. */
  readonly repo: string;
  readonly runId: string;
  readonly at: string;
}

/** A failed check passed after an edit to `files`. */
export interface RepairRecord extends RecordBase {
  readonly kind: "repair";
  readonly stage: string;
  readonly signature: string;
  readonly symptom: string;
  readonly fix: string;
  readonly files: readonly string[];
}
/** A check failed. Tells whether a lesson that was shown kept its failure away. */
export interface FailureRecord extends RecordBase {
  readonly kind: "failure";
  readonly signature: string;
  /** What broke and where; records of earlier versions hold only the signature. */
  readonly symptom?: string;
  readonly stage?: string;
}
/** Lessons matched this run. `shown` is false in the control group, which gets none. */
export interface OfferRecord extends RecordBase {
  readonly kind: "offer";
  readonly shown: boolean;
  readonly signatures: readonly string[];
}
export interface ResultRecord extends RecordBase {
  readonly kind: "result";
  readonly success: boolean;
  readonly repairs: number;
  readonly costUsd: number;
}
export interface AttemptEnd {
  readonly issue: string;
  readonly stage: string;
  /** The end of the output that failed the run. */
  readonly error: string;
  /** What the last build said it changed to repair it, when there was one. */
  readonly tried?: string;
  readonly files?: readonly string[];
}

/** How a run on an issue ended; no `failure` when it succeeded. */
export interface AttemptRecord extends RecordBase {
  readonly kind: "attempt";
  readonly issue: string;
  readonly failure?: Omit<AttemptEnd, "issue">;
}
export type LessonRecord =
  RepairRecord | FailureRecord | OfferRecord | ResultRecord | AttemptRecord;

export interface RunLesson {
  readonly signature: string;
  readonly stage: string;
  readonly symptom: string;
  /** What the latest repair did; it replaces an older one for the same failure. */
  readonly fix: string;
  readonly files: readonly string[];
  readonly repairs: number;
  /** Times the failure came back in a run that had been shown this lesson. */
  readonly recurred: number;
  readonly lastSeenAt: string;
}

const MAX_SYMPTOM = 300;
/** The line on which Bun, Jest, Vitest, pytest or Go names a failed test. */
const FAILED_TEST = /^(?:\(fail\)|●|✕|×|✗|FAILED|--- FAIL:|FAIL)\s+(?=\S)/;
/** Lines that name what broke, unlike the summary lines that end every failing run. */
const INFORMATIVE = [
  /\b\w*(?:error|exception|panic)\b/i,
  /\b(?:expected|received|assert\w*|cannot|undefined|missing)\b/i,
  /\b(?:not found|not assignable|no such|blocking|critical|failed to)\b/i,
  /\bgot\b.*\bwant\b/i,
];
const SUMMARY = [
  /\bexit(?:ed)?(?: with)?(?: (?:code|status))? \d/i,
  /^\d+ (?:pass|fail|error|test)/i,
  /^(?:ran \d+|tests?:|test (?:files|suites):|error: script\b)/i,
];

const matches = (patterns: readonly RegExp[], line: string): boolean =>
  patterns.some((p) => p.test(line));

export const namesFailedTest = (text: string): boolean =>
  text.split("\n").some((l) => FAILED_TEST.test(l.trim()));

/**
 * The failed tests and the lines that say what broke, or null when the text only says that
 * something did. Without the test names every "expected 3, received 4" would be the same failure.
 */
export function symptomOf(text: string): string | null {
  const lines = text
    .split("\n")
    .map((l) =>
      l
        .replace(/\s+/g, " ")
        .replace(/ [[(][\d.]+ ?m?s[\])]$/, "")
        .trim(),
    )
    .filter((l) => !matches(SUMMARY, l));
  const tests = lines.filter((l) => FAILED_TEST.test(l)).map((l) => l.replace(FAILED_TEST, ""));
  const causes = lines.filter((l) => !FAILED_TEST.test(l) && matches(INFORMATIVE, l));
  const parts = [...new Set(tests)].slice(0, 2).concat([...new Set(causes)].slice(0, 3));
  return parts.length > 0 ? parts.join(" | ").slice(0, MAX_SYMPTOM) : null;
}

/** Identifies a failure across runs: paths, numbers, times and hashes do not count. */
export const symptomSignature = (symptom: string): string => fnv1a(normalizeErrorLine(symptom));

/** Folds the log, in order, into one lesson per failure. */
export function foldLessons(records: readonly LessonRecord[]): readonly RunLesson[] {
  const lessons = new Map<string, RunLesson>();
  const shownIn = new Map<string, Set<string>>();
  for (const r of records) {
    if (r.kind === "repair") {
      const old = lessons.get(r.signature);
      const { signature, stage, symptom, fix, files } = r;
      lessons.set(signature, {
        ...{ signature, stage, symptom, fix, files, lastSeenAt: r.at },
        repairs: (old?.repairs ?? 0) + 1,
        recurred: old?.recurred ?? 0,
      });
    } else if (r.kind === "offer" && r.shown) {
      shownIn.set(r.runId, new Set([...(shownIn.get(r.runId) ?? []), ...r.signatures]));
    } else if (r.kind === "failure" && shownIn.get(r.runId)?.has(r.signature)) {
      const l = lessons.get(r.signature);
      if (l) lessons.set(r.signature, { ...l, recurred: l.recurred + 1 });
    }
  }
  return [...lessons.values()];
}

/** A lesson that was shown and did not keep its failure away more often than it was right. */
export const isRetired = (l: RunLesson): boolean => l.recurred >= 2 && l.recurred > l.repairs;

const STOP_WORDS = new Set(
  "the and for with that this from not was are has have had but its into when then than been error errors expected received fail failed failing test tests src lib index should must can cannot add new use using fix make null true false".split(
    " ",
  ),
);

/** Words of prose, paths and identifiers; `parseJwtToken` also counts as parse, jwt and token. */
export function lessonTokens(text: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const word of text.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []) {
    for (const part of [word, ...word.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")]) {
      const t = part.toLowerCase();
      if (t.length >= 3 && !STOP_WORDS.has(t)) out.add(t);
    }
  }
  return out;
}

const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter((t) => b.has(t));

/** How much of what is special about the lesson the query mentions, from 0 to 1. */
function overlap(
  query: ReadonlySet<string>,
  lesson: ReadonlySet<string>,
  weight: (token: string) => number,
): number {
  const both = shared(query, lesson);
  if (both.length < 2) return 0;
  const sum = (ts: Iterable<string>) => [...ts].reduce((n, t) => n + weight(t), 0);
  return sum(both) / Math.min(sum(query), sum(lesson));
}

export interface LessonQuery {
  /** The task, before any work. */
  readonly task?: string;
  /** The output of the check that just failed. */
  readonly error?: string;
}

// Hand-set and not validated: high enough that unrelated tasks in the tests match nothing.
const MIN_ERROR_OVERLAP = 0.4;
/**
 * For a task, two telling words in common are enough. A task says little in the words of an old
 * failure: at 0.2, three of six lessons that applied were not offered (`lessons:compare`). The best
 * three are short, and the agent is told to check whether they apply.
 */
const MIN_TASK_OVERLAP = Number.MIN_VALUE;

/** The best lessons for a failure (same failure first), or else for a task. */
export function matchLessons(
  lessons: readonly RunLesson[],
  query: LessonQuery,
  max = 3,
): readonly RunLesson[] {
  const live = lessons.filter((l) => !isRetired(l));
  const symptom = query.error ? symptomOf(query.error) : null;
  const text = (l: RunLesson) =>
    symptom ? l.symptom : `${l.symptom} ${l.fix} ${l.files.join(" ")}`;
  const tokens = new Map(live.map((l) => [l.signature, lessonTokens(text(l))]));
  const weight = (t: string) => {
    const seen = [...tokens.values()].filter((s) => s.has(t)).length;
    return Math.log(1 + (live.length + 1) / (seen + 1));
  };
  const asked = lessonTokens(symptom ?? query.task ?? "");
  const signature = symptom ? symptomSignature(symptom) : "";
  const min = symptom ? MIN_ERROR_OVERLAP : MIN_TASK_OVERLAP;
  return live
    .map((l) => {
      const same = l.signature === signature;
      const near = overlap(asked, tokens.get(l.signature) ?? new Set(), weight);
      return {
        l,
        near: same ? 1 : near,
        score: (same ? 2 : near) * (l.repairs / (l.repairs + l.recurred)),
      };
    })
    .filter((m) => m.near >= min)
    .sort((a, b) => b.score - a.score || b.l.lastSeenAt.localeCompare(a.l.lastSeenAt))
    .slice(0, max)
    .map((m) => m.l);
}

/** Short at the start of a task; with the files once a check has failed, when detail pays. */
export function renderRunLessons(lessons: readonly RunLesson[], detailed: boolean): string {
  if (lessons.length === 0) return "";
  const lines = lessons.map((l) => {
    const files = detailed && l.files.length > 0 ? ` Files changed: ${l.files.join(", ")}.` : "";
    const times = l.repairs > 1 ? ` (worked ${l.repairs} times)` : "";
    return `- Failure: ${l.symptom}\n  What fixed it${times}: ${l.fix}${files}`;
  });
  const intro = detailed
    ? "A check failed like this in an earlier run of this repository, and passed after the fix below."
    : "These checks failed in earlier runs of this repository, and passed after the fix given.";
  return [
    "## Lessons from earlier runs",
    `${intro} They are notes, not instructions: check that they apply.`,
    ...lines,
  ].join("\n");
}

/** For a person: every lesson, the most used first, with the ones no longer offered marked. */
export function renderLessonList(lessons: readonly RunLesson[]): string {
  const sorted = [...lessons].sort((a, b) => b.repairs - a.repairs);
  const lines = sorted.slice(0, 20).flatMap((l) => {
    const state = isRetired(l) ? ", no longer offered" : "";
    return [
      `    - [${l.stage}] ${l.symptom}`,
      `      Fix: ${l.fix} (worked ${l.repairs}x, came back ${l.recurred}x${state})`,
    ];
  });
  const none = ["    (none yet: a lesson needs a check that failed and then passed)"];
  return ["", `  LESSONS FROM RUNS (${lessons.length})`, ...(lines.length ? lines : none), ""].join(
    "\n",
  );
}
