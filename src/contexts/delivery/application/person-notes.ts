/** Messages that a person sends to a run while it works (`shipwright pipeline message`, the dashboard). */
import type { FenceToken, Signals } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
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

const SENT = "person-note";
/** Sent on by the build loop, which has a journal of its own: the engineer has it, the pipeline keeps it. */
const HEARD_BY_BUILD = "person-note:heard";

async function takeAll(signals: Signals, runId: string, name: string): Promise<readonly string[]> {
  const texts: string[] = [];
  for (;;) {
    const next = await signals.take(runId, name);
    if (!next.ok || !next.value) return texts;
    const { payload } = next.value;
    if (typeof payload.text === "string") texts.push(payload.text);
  }
}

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
  const run = summarizeRuns(history).findLast((r) => r.issue?.replace(/^#/, "") === number);
  if (run?.status !== "running" && run?.status !== "waiting") {
    return refuse(`No run of issue #${number} is open, so nobody would read the message.`);
  }
  const sent = await signals.send({ runId: run.id, name: SENT, payload: { text: note, at } });
  return sent.ok ? ok(run.id) : refuse(sent.error.message);
}

/** For the build loop: what came since the last look, as text for the goal. */
export async function hearDuringBuild(signals: Signals, runId: string): Promise<string> {
  const notes = await takeAll(signals, runId, SENT);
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

/** Before each stage: keeps what a person wrote, and says where the run goes when that changes it. */
export async function hearPerson(
  state: PipelineState,
  stage: StageId,
  { fence, ports, emit }: RunContext,
): Promise<{ readonly state: PipelineState; readonly turn?: DecideOutcome }> {
  const { signals, journal } = ports.durability;
  const heard = await takeAll(signals, state.runId, HEARD_BY_BUILD);
  const fresh = await takeAll(signals, state.runId, SENT);
  if (heard.length + fresh.length === 0) return { state };
  const personNotes = [...(state.personNotes ?? []), ...heard, ...fresh];
  const next: PipelineState = { ...state, personNotes };
  if (fresh.length === 0) return { state: next };
  const effect = effectOfNote(state, stage);
  emit(`  ✉ A person wrote to this run, ${TELLS[effect]}: ${fresh.join(" | ")}`);
  for (const message of fresh) {
    const data = { issue: state.issueNumber, stage, message, effect };
    const at = new Date(ports.now()).toISOString();
    await journal.append(fence, { type: "pipeline.human_message", at, data });
  }
  if (effect === "builds_again") return { state: next, turn: buildAgain(next) };
  if (effect === "waits") {
    return { state: next, turn: decide(next, { type: "stage_needs_approval", stage }) };
  }
  return { state: next };
}
