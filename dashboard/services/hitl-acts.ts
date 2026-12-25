// What the control panel's buttons do. Each one acts on the real run or daemon, and answers with
// what happened: a button that can't do what it says must say so (ADR-0076).

import type { HitlRequest } from "./hitl-control.js";
import { type IssueRef, issueLabel } from "./issue-ref.js";

export interface HitlActs {
  /** Runs `shipwright pipeline approve|reject|message --issue N`; the error says why it can't. */
  answerRun: (verb: "approve" | "reject" | "message", issue: IssueRef, text?: string) => Promise<void>;
  /** Stops new work and pauses every running job. */
  brake: (actor: string) => Promise<{ paused: number; running: number }>;
}

export interface HitlOutcome {
  readonly status: "done" | "refused" | "recorded";
  readonly outcome: string;
}

const done = (outcome: string): HitlOutcome => ({ status: "done", outcome });
const refused = (outcome: string): HitlOutcome => ({ status: "refused", outcome });

async function act({ action, issue, reason, actor }: HitlRequest, acts: HitlActs): Promise<HitlOutcome> {
  if (action === "rollback_canary") {
    return { status: "recorded", outcome: "Nothing was rolled back: Shipwright does not run your canary. Roll it back where you deploy." };
  }
  if (action === "kill_switch") {
    const { paused, running } = await acts.brake(actor);
    const said = `New work is stopped, and ${paused} of ${running} running job(s) are paused`;
    return paused === running ? done(said) : refused(said);
  }
  if (issue === undefined) return refused("Say which issue: its number is missing");
  if (action === "approve") {
    await acts.answerRun("approve", issue);
    return done(`The run of issue ${issueLabel(issue)} goes on`);
  }
  await acts.answerRun("message", issue, reason);
  return done(`The run of issue ${issueLabel(issue)} got the request`);
}

export const performHitl = (request: HitlRequest, acts: HitlActs): Promise<HitlOutcome> =>
  act(request, acts).catch((error: unknown) => refused(error instanceof Error ? error.message : String(error)));
