import { describe, expect, test } from "bun:test";
import { MODEL } from "./harbor";
import { trialOf } from "./trials";

interface Said {
  readonly agent?: string;
  readonly reward?: number;
  readonly ended?: string;
  readonly broke?: string;
  readonly handedIn?: boolean;
}

/** What Harbor writes for one try. */
const result = ({ agent = "shipwright", reward, ended, broke, handedIn }: Said) => ({
  task_name: "swe-rebench/a__b-1",
  agent_info: { name: agent, model_info: { name: MODEL } },
  agent_result: { cost_usd: 1.5, ...(ended ? { metadata: { ended, handed_in: handedIn } } : {}) },
  verifier_result: reward === undefined ? null : { rewards: { reward } },
  exception_info: broke ? { exception_type: broke } : null,
  agent_execution: { started_at: "2026-12-27T05:00:00Z", finished_at: "2026-12-27T05:12:30Z" },
});
const outcome = (said: Said) => trialOf(result(said)).outcome;

describe("trialOf", () => {
  test("reads the task, the cost and the time", () => {
    expect(trialOf(result({ reward: 1, ended: "finished" }))).toEqual({
      ...{ task: "a__b-1", agent: "shipwright", model: MODEL, outcome: "solved" },
      ...{ ended: "finished", costUsd: 1.5, minutes: 12.5, vouched: true, faults: null },
    });
  });

  test("tells a wrong change from no change, and neither is solved", () => {
    expect(outcome({ reward: 0, ended: "finished" })).toBe("wrong");
    expect(outcome({ reward: 0, ended: "stopped" })).toBe("gave_up");
    expect(outcome({ reward: 0, ended: "out_of_time" })).toBe("gave_up");
    expect(outcome({ agent: "plain-claude", reward: 0 })).toBe("wrong");
  });

  test("a stopped arm that handed in its change is judged by it, and does not vouch for it", () => {
    const arm = { agent: "shipwright-thin", ended: "stopped", handedIn: true };
    expect(trialOf(result({ ...arm, reward: 1 }))).toMatchObject({
      ...{ outcome: "solved", vouched: false },
    });
    expect(outcome({ ...arm, reward: 0 })).toBe("wrong");
    expect(outcome({ ...arm, reward: 0, handedIn: false })).toBe("gave_up");
    expect(trialOf(result({ agent: "plain-claude", reward: 1 })).vouched).toBeNull();
  });

  test("a contestant that ran out of time or crashed failed by itself", () => {
    expect(outcome({ agent: "plain-claude", reward: 0, broke: "AgentTimeoutError" })).toBe("wrong");
    expect(outcome({ agent: "plain-claude", reward: 1, broke: "AgentTimeoutError" })).toBe(
      "solved",
    );
  });

  test("what the account, the network or our own script broke says nothing", () => {
    expect(outcome({ reward: 0, broke: "ApiUsageLimitError", ended: "account_refused" })).toBe(
      "invalid",
    );
    expect(outcome({ reward: 0, ended: "model_unreachable" })).toBe("invalid");
    expect(outcome({ ended: "finished" })).toBe("invalid");
    expect(outcome({ reward: 0, broke: "NonZeroAgentExitCodeError" })).toBe("invalid");
  });
});
