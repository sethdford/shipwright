/** Reads the results that Harbor writes: one folder for each try of one contestant at one task. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { faultsOf } from "./ready";

/**
 * - `solved`: the hidden tests pass.
 * - `wrong`: the contestant handed in a change, and the hidden tests fail.
 * - `gave_up`: it handed in nothing. Counts as not solved, like `wrong`.
 * - `invalid`: the account, the network or the machine broke the try, so it says nothing and is run again.
 */
export type Outcome = "solved" | "wrong" | "gave_up" | "invalid";

export interface Trial {
  readonly task: string;
  readonly agent: string;
  readonly model: string;
  readonly outcome: Outcome;
  /** How the run ended, in the contestant's or Harbor's words. */
  readonly ended: string;
  readonly costUsd: number | null;
  readonly minutes: number | null;
  /** Whether it says that its change is right. Null for one that says nothing about it. */
  readonly vouched: boolean | null;
  /** What keeps its change from being merged as it is (`ready.ts`). Null when the change was not saved. */
  readonly faults: readonly string[] | null;
}

const When = z.object({ started_at: z.string().nullish(), finished_at: z.string().nullish() });

const Result = z.object({
  task_name: z.string(),
  agent_info: z.object({
    name: z.string(),
    model_info: z.object({ name: z.string() }).nullish(),
  }),
  agent_result: z
    .object({
      cost_usd: z.number().nullish(),
      metadata: z.record(z.string(), z.unknown()).nullish(),
    })
    .nullish(),
  verifier_result: z.object({ rewards: z.record(z.string(), z.number()).nullish() }).nullish(),
  exception_info: z.object({ exception_type: z.string() }).nullish(),
  agent_execution: When.nullish(),
});
type Result = z.infer<typeof Result>;

/** The contestant itself ran out of time or crashed. Every other exception is not its fault. */
const ITS_OWN = new Set(["AgentTimeoutError", "NonZeroAgentExitCodeError"]);

function outcomeOf(r: Result): Outcome {
  const broke = r.exception_info?.exception_type;
  if (broke && !ITS_OWN.has(broke)) return "invalid";
  // run-task.sh always says how the run ended. When it did not, the script itself broke.
  if (broke && r.agent_info.name.startsWith("shipwright") && !r.agent_result?.metadata?.ended)
    return "invalid";
  // Harbor sees by itself that plain Claude Code could not reach the model. Here run-task.sh says it.
  if (r.agent_result?.metadata?.ended === "model_unreachable") return "invalid";
  const reward = r.verifier_result?.rewards?.reward;
  if (reward === undefined) return "invalid";
  if (reward === 1) return "solved";
  const ended = r.agent_result?.metadata?.ended;
  if (r.agent_result?.metadata?.handed_in === true) return "wrong";
  return ended !== undefined && ended !== "finished" ? "gave_up" : "wrong";
}

function minutesOf(when: z.infer<typeof When> | null | undefined): number | null {
  if (!when?.started_at || !when.finished_at) return null;
  return Math.round((Date.parse(when.finished_at) - Date.parse(when.started_at)) / 6000) / 10;
}

export function trialOf(json: unknown, change: string | null = null): Trial {
  const r = Result.parse(json);
  const said = r.agent_result?.metadata?.ended;
  return {
    task: r.task_name.replace(/^.*\//, ""),
    agent: r.agent_info.name,
    model: r.agent_info.model_info?.name ?? "",
    outcome: outcomeOf(r),
    ended: r.exception_info?.exception_type ?? (typeof said === "string" ? said : "finished"),
    costUsd: r.agent_result?.cost_usd ?? null,
    minutes: minutesOf(r.agent_execution),
    vouched: typeof said === "string" ? said === "finished" : null,
    faults: change === null ? null : faultsOf(change),
  };
}

const textOf = (file: string): string | null =>
  existsSync(file) ? readFileSync(file, "utf8") : null;

/** Every try in a Harbor job folder. */
export function trialsIn(job: string): readonly Trial[] {
  if (!existsSync(job)) return [];
  return readdirSync(job, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      const result = textOf(join(job, d.name, "result.json"));
      const change = textOf(join(job, d.name, "agent", "change.patch"));
      return result === null ? [] : [trialOf(JSON.parse(result), change)];
    });
}
