/** Messages that a person sends to a run while it works (`shipwright pipeline message`, the dashboard). */
import type { FenceToken, Signals } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { goOnSignal } from "../../../shared/kernel/run-signals";
import {
  buildAgain,
  effectOfNote,
  MAX_NOTE_CHARS,
  type NoteEffect,
  renderPersonNotes,
} from "../domain/person-notes";
import { type DecideOutcome, decide } from "../domain/pipeline-machine";
import type { PipelineState, StageId } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import { openRunOf } from "./person-answers";

const SENT = "person-note";
/** Sent on by the build loop, which has a journal of its own: the engineer has it, the pipeline keeps it. */
const HEARD_BY_BUILD = "person-note:heard";

interface Note {
  readonly text: string;
  /** Sent while the run waited for this person: it is the answer, and asks for another change. */
  readonly answers: boolean;
}

async function takeAll(signals: Signals, runId: string, name: string): Promise<readonly Note[]> {
  const notes: Note[] = [];
  for (;;) {
    const next = await signals.take(runId, name);
    if (!next.ok || !next.value) return notes;
    const { text, answers } = next.value.payload;
    if (typeof text === "string") notes.push({ text, answers: answers === true });
  }
}

const textsOf = (notes: readonly Note[]) => notes.map((note) => note.text);

/** Hands a message to the open run of an issue. Answers with the id of that run. */
export async function sendPersonNote(
  signals: Signals,
  history: readonly RunEvent[],
  { issue, text }: { readonly issue: string; readonly text: string },
  at: string,
): Promise<Result<string, AdapterError>> {
  const refuse = (message: string) => err({ kind: "failed" as const, message });
  const note = text.trim();
  if (!note) return refuse("The message is empty.");
  if (note.length > MAX_NOTE_CHARS) {
    return refuse(`The message has ${note.length} characters; the limit is ${MAX_NOTE_CHARS}.`);
  }
  const number = issue.replace(/^#/, "");
  const run = openRunOf(history, number);
  if (!run) return refuse(`No run of issue #${number} is open, so nobody would read the message.`);
  const answers = run.status === "waiting";
  const payload = { text: note, at, answers };
  const sent = await signals.send({ runId: run.id, name: SENT, payload });
  if (!sent.ok) return refuse(sent.error.message);
  // A run that waits reads nothing until somebody goes on with it.
  if (answers && run.lastStage) {
    await signals.send({ runId: run.id, name: goOnSignal(run.lastStage), payload: { at } });
  }
  return ok(run.id);
}

/** For the build loop: what came since the last look, as text for the goal. */
export async function hearDuringBuild(signals: Signals, runId: string): Promise<string> {
  const notes = textsOf(await takeAll(signals, runId, SENT));
  for (const text of notes) {
    await signals.send({ runId, name: HEARD_BY_BUILD, payload: { text } });
  }
  return renderPersonNotes(notes);
}

interface RunContext {
  readonly fence: FenceToken;
  readonly ports: PipelinePorts;
  readonly emit: (line: string) => void;
}

const TELLS: Readonly<Record<NoteEffect, string>> = {
  goes_on: "the run takes it along",
  builds_again: "back to the build with it",
  waits: "the change is already up for merging, so the run waits for you",
  too_late: "but the change is already merged, so nothing acts on it",
};

/** An approval was for the change as it was. The one that is built now needs a new one. */
async function forgetApprovals(state: PipelineState, signals: Signals): Promise<void> {
  for (const { id } of state.stages) await signals.take(state.runId, `approve:${id}`);
}

/** Before each stage: keeps what a person wrote, and says where the run goes when that changes it. */
export async function hearPerson(
  state: PipelineState,
  stage: StageId,
  { fence, ports, emit }: RunContext,
): Promise<{ readonly state: PipelineState; readonly turn?: DecideOutcome }> {
  const { signals, journal } = ports.durability;
  const heard = textsOf(await takeAll(signals, state.runId, HEARD_BY_BUILD));
  const notes = await takeAll(signals, state.runId, SENT);
  const fresh = textsOf(notes);
  if (heard.length + fresh.length === 0) return { state };
  const personNotes = [...(state.personNotes ?? []), ...heard, ...fresh];
  const next: PipelineState = { ...state, personNotes };
  if (fresh.length === 0) return { state: next };
  const effect = effectOfNote(
    state,
    stage,
    notes.some((note) => note.answers),
  );
  emit(`  ✉ A person wrote to this run, ${TELLS[effect]}: ${fresh.join(" | ")}`);
  for (const message of fresh) {
    const data = { issue: state.issueNumber, stage, message, effect };
    const at = new Date(ports.now()).toISOString();
    await journal.append(fence, { type: "pipeline.human_message", at, data });
  }
  if (effect === "builds_again") {
    await forgetApprovals(state, signals);
    return { state: next, turn: buildAgain(next) };
  }
  if (effect === "waits") {
    return { state: next, turn: decide(next, { type: "stage_needs_approval", stage }) };
  }
  return { state: next };
}
