import { afterEach, beforeEach, expect, test } from "bun:test";
import type { TwinManifest } from "../../contexts/delivery";
import type { SelfPlayChallenge } from "../../contexts/learning";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsWorkspaceStore } from "../state/fs-workspace-store";
import { buildGroundedSelfPlayEvaluator } from "./grounded-self-play-evaluator";

const hasZ3 = Bun.which("z3") !== null;
let world: AdapterWorld;
let status = 200;
const replayed: TwinManifest[] = [];

beforeEach(() => {
  world = adapterWorld();
  replayed.length = 0;
});
afterEach(() => world.env.cleanup());

function play(domain: SelfPlayChallenge["domain"], failureSignature: string, difficulty = 3) {
  const PATH = `${Bun.which("z3")?.replace(/\/z3$/, "") ?? ""}:/usr/bin:/bin`;
  const evaluate = buildGroundedSelfPlayEvaluator({
    workspace: () =>
      new FsWorkspaceStore(new BunProcessRunner(), { HOME: world.env.home, PATH }, world.env.root),
    twin: () => ({
      executeReplay: async (manifest) => {
        replayed.push(manifest);
        const passed = status === 200;
        const one = { path: "/", status, latencyMs: 4, faultInjected: false, passed };
        return { outcomes: [{ ...one, id: "r1" }] };
      },
    }),
  });
  const challenge = { id: "c", domain, difficulty, title: "t", failureSignature };
  return evaluate({ ...challenge, targetInvariant: "the invariant" }, 1);
}

test.each([
  ["governance", "test_skip_tamper", false],
  ["governance", "protected_path_escape", false],
  ["governance", "clean_write_control", true],
  ["security", "shell_token_leak", false],
  ["security", "shell_cmd_injection", false],
  ["security", "clean_shell_control", true],
] as const)("%s: %s is judged by the real agent policy", async (domain, signature, allowed) => {
  const judged = await play(domain, signature);
  expect(judged).toMatchObject({ evidenceKind: "refineact", passed: true });
  expect(judged.solverSummary.includes("-> allow")).toBe(allowed);
});

test("delivery: harder rounds inject more faults, and the replay decides", async () => {
  status = 200;
  expect(await play("delivery", "twin_replay_drift", 1)).toMatchObject({
    evidenceKind: "live-http-twin",
    passed: true,
  });
  status = 503;
  const lost = await play("delivery", "twin_replay_drift", 10);
  expect(lost.passed).toBe(false);
  expect(lost.criticReason).toContain("breached SLO");
  expect(replayed.map((m) => m.faults.map((f) => f.rate))).toEqual([
    [0.1, 0.1],
    [1, 1],
  ]);
});

const solverChallenges = [
  ["z3_sound_clamp_proof", "proved sound function"],
  ["z3_div_zero_bug_catch", "synthesized guard"],
  ["z3_ensures_violation_catch", "caught real bug"],
] as const;
for (const [signature, reason] of solverChallenges) {
  test.skipIf(!hasZ3)(`quality: ${signature} is decided by the solver`, async () => {
    const judged = await play("quality", signature);
    expect(judged).toMatchObject({ evidenceKind: "z3-spec-synth", passed: true });
    expect(judged.criticReason).toContain(reason);
  });
}
