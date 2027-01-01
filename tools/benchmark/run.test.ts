import { describe, expect, test } from "bun:test";
import { contestantsIn, harborArgv, MODEL, signIn } from "./harbor";
import { closeNetwork, shardOf } from "./prepare-tasks";
import { overhead } from "./rehearse";
import { playAll, type Slot, slotsFor } from "./run";
import type { Trial } from "./trials";

const trial = (over: Partial<Trial> = {}): Trial => ({
  ...{ task: "a", agent: "shipwright", model: MODEL, outcome: "solved", ended: "finished" },
  ...{ costUsd: 2, minutes: 5, vouched: true, faults: null },
  ...over,
});

function playing(answers: readonly (Trial | null)[], done: (s: Slot) => Trial | null = () => null) {
  const played: string[] = [];
  const ports = {
    play: async (s: Slot) => {
      played.push(`${s.task} ${s.contestant} ${s.n}`);
      return answers[Math.min(played.length, answers.length) - 1] ?? null;
    },
    ...{ done, now: () => 0, freeGb: () => 100, say: () => {} },
  };
  return { played, ports };
}
const LIMITS = { budgetUsd: 100, deadlineMs: 1 };

describe("playAll", () => {
  test("starts nothing on a full disk, and counts a try of unknown cost", async () => {
    const full = playing([trial()]);
    const stopped = await playAll(slotsFor(["a"], 1), LIMITS, { ...full.ports, freeGb: () => 3 });
    expect(stopped).toContain("disk");
    expect(full.played).toEqual([]);
    const unknown = playing([trial({ costUsd: null })]);
    const limits = { ...LIMITS, budgetUsd: 4 };
    expect(await playAll(slotsFor(["a"], 1), limits, unknown.ports)).toContain("budget");
    expect(unknown.played).toHaveLength(1);
  });

  test("gives both contestants every task, and lets them take turns at going first", async () => {
    const { played, ports } = playing([trial()]);
    expect(await playAll(slotsFor(["a", "b"], 1), LIMITS, ports)).toBeNull();
    expect(played).toEqual([
      ...["a plain-claude 1", "a shipwright 1", "b shipwright 1", "b plain-claude 1"],
    ]);
  });

  test("stops before the try that would start with the budget spent", async () => {
    const { played, ports } = playing([trial()]);
    const why = await playAll(slotsFor(["a", "b"], 3), { ...LIMITS, budgetUsd: 5 }, ports);
    expect(why).toBe("the budget of $5 is spent");
    expect(played).toHaveLength(3);
  });

  test("stops when the account refuses, and when the time is up", async () => {
    const refused = trial({ outcome: "invalid", ended: "ApiUsageLimitError" });
    const { played, ports } = playing([refused]);
    expect(await playAll(slotsFor(["a"], 1), LIMITS, ports)).toContain("refused");
    expect(played).toHaveLength(1);
    const late = playing([trial()]);
    expect(await playAll(slotsFor(["a"], 1), { ...LIMITS, deadlineMs: 0 }, late.ports)).toBe(
      "the time is up",
    );
    expect(late.played).toHaveLength(0);
  });

  test("makes a broken try again, three times at most, and never a valid one", async () => {
    const { played, ports } = playing([trial({ outcome: "invalid" }), null, trial()]);
    await playAll(slotsFor(["a"], 1).slice(0, 1), LIMITS, ports);
    expect(played).toHaveLength(3);
    const always = playing([null]);
    await playAll(slotsFor(["a"], 1).slice(0, 1), LIMITS, always.ports);
    expect(always.played).toHaveLength(3);
    const again = playing([trial()], () => trial({ outcome: "wrong" }));
    await playAll(slotsFor(["a"], 1), LIMITS, again.ports);
    expect(again.played).toHaveLength(0);
  });
});

test("both contestants get the same model, effort, machine and time", () => {
  const argv = (contestant: "shipwright" | "plain-claude") =>
    harborArgv({ contestant, task: "t", bundle: "b.tar.gz", jobs: "j", name: "n" }).join(" ");
  for (const text of [argv("shipwright"), argv("plain-claude")]) {
    expect(text).toContain(`-m anthropic/${MODEL} --agent-timeout-multiplier 2 --override-cpus 4`);
    expect(text).toContain("effort=high");
  }
  expect(argv("plain-claude")).not.toContain("compose");
});

test("other arms play only when they are named, and a wrong name starts nothing", () => {
  expect(contestantsIn("")).toEqual(["shipwright", "plain-claude"]);
  const arms = contestantsIn("plain-claude, shipwright-thin");
  expect(slotsFor(["a"], 1, arms).map((s) => s.contestant)).toEqual([
    ...(["shipwright-thin", "plain-claude"] as const),
  ]);
  const t = { task: "t", bundle: "b", jobs: "j", name: "n" };
  const argv = harborArgv({ ...t, contestant: "shipwright-thin" }).join(" ");
  expect(argv).toContain("contestants:ShipwrightThin ");
  expect(argv).toContain("sandbox.compose.yaml");
  expect(() => contestantsIn("shipwrong")).toThrow("no contestant is called shipwrong");
});

test("Pi plays with the same model and effort, a fixed version and nothing of Shipwright", () => {
  const t = { task: "t", bundle: "b", jobs: "j", name: "n" };
  const argv = harborArgv({ ...t, contestant: "plain-pi" }).join(" ");
  expect(argv).toContain(`-m anthropic/${MODEL} --agent-timeout-multiplier 2 --override-cpus 4`);
  expect(argv).toMatch(
    /-a contestants:PlainPi --ak reasoning_effort=high --ak version=\d+\.\d+\.\d+$/,
  );
});

test("only Pi gets the key that is Pi's", () => {
  const env = { BENCH_PI_API_KEY: "pi", CLAUDE_CODE_OAUTH_TOKEN: "sub" };
  expect(signIn("plain-pi", env).ANTHROPIC_API_KEY).toBe("pi");
  for (const who of ["plain-claude", "shipwright"] as const)
    expect(signIn(who, env)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "sub" });
  expect(signIn("plain-pi", {}).ANTHROPIC_API_KEY).toBeUndefined();
});

test("a rehearsal says what a harness sends by itself", () => {
  expect(overhead([12_400, 15_000])).toBe(
    "asked the model 2 times: 12 KB the first time, 27 KB in all",
  );
  expect(overhead([])).toContain("0 times");
});

describe("prepare-tasks", () => {
  const TOML = "[agent]\ntimeout_sec = 3000.0\n\n[environment]\ncpus = 1\n\n[environment.env]\n";

  test("closes the network for the agent only", () => {
    const task = Bun.TOML.parse(closeNetwork(TOML, ["api.anthropic.com"]));
    expect(task).toEqual({
      agent: { network_mode: "allowlist", allowed_hosts: ["api.anthropic.com"], timeout_sec: 3000 },
      environment: { cpus: 1, env: { GOTOOLCHAIN: "auto" } },
    });
    expect(() => closeNetwork(closeNetwork(TOML, []), [])).toThrow("already has a network rule");
  });

  test("shards hold every task once", () => {
    const names = ["c", "a", "d", "b", "e"];
    expect(shardOf(names, "1/2")).toEqual(["a", "c", "e"]);
    expect(shardOf(names, "2/2")).toEqual(["b", "d"]);
    for (const wrong of ["3/2", "0/2", "x", ""]) expect(() => shardOf(names, wrong)).toThrow();
  });
});
