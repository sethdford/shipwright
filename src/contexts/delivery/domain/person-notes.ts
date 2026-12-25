/** What a person tells a run while it works: who hears it, and what the run does about it. Pure. */
import type { DecideOutcome } from "./pipeline-machine";
import type { PipelineState, StageId, StageStatus } from "./pipeline-types";

/** Long enough for a paragraph or two; the engineer reads it again in every iteration. */
export const MAX_NOTE_CHARS = 4000;

/** The notes as a section of the goal, or nothing. */
export function renderPersonNotes(notes: readonly string[]): string {
  if (notes.length === 0) return "";
  const items = notes.map((note) => `- ${note.replaceAll("\n", "\n  ")}`);
  return [
    "## Added By A Person While The Run Worked",
    "This counts as part of the goal and wins where the two differ.",
    ...items,
  ].join("\n");
}

/**
 * - `goes_on`: the build still comes, and reads it there.
 * - `builds_again`: the build is over, and there is no pull request yet or the run waited for this answer.
 * - `waits`: the change is already up for merging, so the person decides what happens to it.
 * - `too_late`: the change is merged. What watches it must not stop for a message.
 */
export type NoteEffect = "goes_on" | "builds_again" | "waits" | "too_late";

/** `answers`: the person wrote it while the run waited for an answer. */
export function effectOfNote(state: PipelineState, stage: StageId, answers: boolean): NoteEffect {
  const at = (id: StageId) => state.stages.findIndex((s) => s.id === id && s.enabled);
  const [build, pr, merge, now] = [at("build"), at("pr"), at("merge"), at(stage)];
  if (build !== -1 && now <= build) return "goes_on";
  if (build !== -1 && pr !== -1 && now <= pr) return "builds_again";
  if (merge !== -1 && now > merge) return "too_late";
  if (answers && build !== -1) return "builds_again";
  // The person has just let this stage go on, and wrote the note before that.
  return state.approvedStage === stage ? "goes_on" : "waits";
}

/** Back to the build. Whatever came after it judged another change, so all of it runs again. */
export function buildAgain(state: PipelineState): DecideOutcome {
  const build = state.stages.findIndex((s) => s.id === "build");
  const after = new Set<string>(state.stages.slice(build + 1).map((s) => s.id));
  const kept = Object.entries(state.stageStatuses).map(([id, status]): [string, StageStatus] => [
    id,
    after.has(id) && status !== "skipped" ? "pending" : status,
  ]);
  return {
    state: {
      ...state,
      status: "running",
      currentStage: "build",
      lastError: "",
      reviewApproved: false,
      approvedStage: undefined,
      stageStatuses: { ...Object.fromEntries(kept), build: "running" },
    },
    effects: [{ type: "run_stage", stage: "build" }],
  };
}
