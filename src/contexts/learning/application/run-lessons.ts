/** Records what runs learn and offers it to later ones (ADR-0048). */
import { classifyFailure } from "../domain/failure";
import { isControlRun } from "../domain/lesson-trial";
import {
  foldLessons,
  type LessonQuery,
  type LessonRecord,
  matchLessons,
  namesFailedTest,
  renderRunLessons,
  symptomOf,
  symptomSignature,
} from "../domain/run-lessons";

export interface RunLessonPorts {
  readonly log: {
    read(repo: string): Promise<readonly LessonRecord[]>;
    append(record: LessonRecord): Promise<void>;
  };
  /**
   * Agent and test output is untrusted and would reach later prompts: returns the text to keep, or
   * null when it must not be kept (a secret, or an attempt to instruct the reader).
   */
  readonly screen: (text: string) => string | null;
  readonly now: () => number;
}

export interface LessonRun {
  readonly repo: string;
  readonly runId: string;
}

export type LessonMode = "trial" | "always" | "off";

const MAX_FIX = 400;
const MAX_FILES = 8;
/** Failures of the surroundings: no edit to the code fixes them, so they teach nothing. */
const NOT_ABOUT_CODE: ReadonlySet<string> = new Set(["auth", "transient", "budget", "environment"]);

function codeSymptom(ports: RunLessonPorts, error: string): string | null {
  if (!namesFailedTest(error) && NOT_ABOUT_CODE.has(classifyFailure({ text: error }))) return null;
  const symptom = symptomOf(error);
  return symptom && ports.screen(symptom);
}

const base = (ports: RunLessonPorts, run: LessonRun) => ({
  repo: run.repo,
  runId: run.runId,
  at: new Date(ports.now()).toISOString(),
});

/** Text for the prompt; empty when nothing matches or the run is a control. */
export async function recallRunLessons(
  ports: RunLessonPorts,
  run: LessonRun,
  query: LessonQuery,
  mode: LessonMode,
): Promise<string> {
  if (mode === "off") return "";
  const found = matchLessons(foldLessons(await ports.log.read(run.repo)), query);
  if (found.length === 0) return "";
  const shown = mode === "always" || !isControlRun(run.runId);
  const signatures = found.map((l) => l.signature);
  await ports.log.append({ ...base(ports, run), kind: "offer", shown, signatures });
  return shown ? renderRunLessons(found, Boolean(query.error)) : "";
}

export async function recordCheckFailure(
  ports: RunLessonPorts,
  run: LessonRun,
  error: string,
): Promise<void> {
  const symptom = codeSymptom(ports, error);
  if (!symptom) return;
  const signature = symptomSignature(symptom);
  await ports.log.append({ ...base(ports, run), kind: "failure", signature });
}

export interface Repair {
  readonly stage: string;
  /** Output of the check before the edit; it passed after it. */
  readonly error: string;
  readonly fix: string;
  readonly files: readonly string[];
}

/** Keeps the lesson, unless the failure or the fix says nothing useful. */
export async function recordRepair(
  ports: RunLessonPorts,
  run: LessonRun,
  repair: Repair,
): Promise<boolean> {
  const symptom = codeSymptom(ports, repair.error);
  const fix = ports.screen(repair.fix.replace(/\s+/g, " ").trim().slice(0, MAX_FIX));
  if (!symptom || !fix || repair.files.length === 0) return false;
  await ports.log.append({
    ...base(ports, run),
    kind: "repair",
    stage: repair.stage,
    signature: symptomSignature(symptom),
    symptom,
    fix,
    files: repair.files.slice(0, MAX_FILES),
  });
  return true;
}

export async function recordRunResult(
  ports: RunLessonPorts,
  run: LessonRun,
  result: { readonly success: boolean; readonly repairs: number; readonly costUsd: number },
): Promise<void> {
  await ports.log.append({ ...base(ports, run), kind: "result", ...result });
}
