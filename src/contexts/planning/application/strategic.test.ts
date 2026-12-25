import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import type { SplitIssue } from "../domain/split";
import type { StrategicPorts } from "../strategic-ports";
import { runStrategic } from "./strategic";

const GOOD = {
  title: "Round totals",
  strategy: "P1: exact numbers",
  problem: "Totals show ten digits.",
  acceptance: ["total(0.1, 0.2) is 0.3"],
  files: ["calc.ts"],
};
const MADE_UP = { ...GOOD, title: "Rewrite the core", files: ["core/engine.ts"] };
const issue = (number: number, title: string, open: boolean, completed: boolean): SplitIssue => ({
  ...{ number, title, open, completed, body: "", labels: ["strategic"] },
});
const nowS = () => Math.floor(Date.now() / 1000);

function world(
  options: {
    proposals?: readonly object[];
    refused?: string;
    events?: readonly RunEvent[];
    strategy?: string;
  } = {},
) {
  const { ws, io, output, errors } = fakeWorkspace({
    files: { "/repo/STRATEGY.md": options.strategy ?? "P1: exact numbers" },
    events: options.events,
    answer: (argv) => ({ stdout: argv[1] === "ls-files" ? "calc.ts\nREADME.md\n" : "feat: add\n" }),
  });
  const asked: string[] = [];
  const created: { title: string; body: string }[] = [];
  const recorded: string[] = [];
  const ports: StrategicPorts = {
    agent: {
      decide: async (req) => {
        asked.push(req.data);
        const value = req.schema.parse({ proposals: options.proposals ?? [GOOD, MADE_UP] });
        return ok({ value, costUsd: 0.1 }) as never;
      },
    },
    filed: async () =>
      ok([
        issue(3, "Shipped idea", false, true),
        issue(4, "Dropped idea", false, false),
        issue(5, "Open idea", true, false),
      ]),
    openTitles: async () => ok(["Open idea"]),
    refusedByIntake: async () => ok(options.refused ?? null),
    createIssue: async (title, body) => ok(created.push({ title, body }) + 6),
    record: async (type) => void recorded.push(type),
  };
  const run = (...args: string[]) => runStrategic(args, ws, io, () => ports);
  return { run, ports, output, errors, asked, created, recorded };
}

test("run shows the proposals, leaves out what names no real file, and files nothing", async () => {
  const w = world();
  expect(await w.run("run")).toBe(0);
  const said = w.output();
  expect(said).toContain("▸ Round totals");
  expect(said).toContain("left out: it names no file of this repository");
  expect(said).toContain("Nothing was filed");
  expect([w.created, w.recorded]).toEqual([[], []]);
  expect(w.asked[0]).toContain("dropped: Dropped idea");
  expect(w.asked[0]).toContain("## Open issues\nOpen idea");
});

test("run --file files behind the intake gate and writes the cycle down", async () => {
  const w = world();
  expect(await w.run("run", "--file")).toBe(0);
  expect(w.created.map((c) => c.title)).toEqual(["Round totals"]);
  expect(w.output()).toContain("filed as #7");
  expect(w.recorded).toEqual(["strategic.issue_created", "strategic.cycle_complete"]);

  const full = world({ refused: "6 strategic issues are open already" });
  expect(await full.run("run", "--file")).toBe(0);
  expect(full.created).toEqual([]);
  expect(full.output()).toContain("not filed: 6 strategic issues are open already");
  expect(full.recorded).toEqual(["strategic.issue_refused", "strategic.cycle_complete"]);
});

test("a cycle that has just filed asks no model, and showing proposals stays possible", async () => {
  const w = world({
    events: [{ type: "strategic.cycle_complete", ts: "", ts_epoch: nowS() - 60 }],
  });
  expect(await w.run("run", "--file")).toBe(1);
  expect(w.errors()).toContain("less than 4 hours ago");
  expect(w.asked).toEqual([]);
  expect(await w.run("cooldown")).toBe(1);
  expect(await w.run("run")).toBe(0);
});

test("without a strategy, or without an answer, the cycle fails and says why", async () => {
  const none = world({ strategy: " " });
  expect(await none.run("run", "--file")).toBe(1);
  expect(none.errors()).toContain("no STRATEGY.md");
  expect(none.asked).toEqual([]);
  expect(none.recorded).toEqual(["strategic.cycle_failed"]);

  const mute = world();
  mute.ports.openTitles = async () => err({ kind: "failed", message: "gh is not signed in" });
  expect(await mute.run("run")).toBe(1);
  expect(mute.errors()).toContain("gh is not signed in");
});

test("outcomes come from the issues themselves", async () => {
  const w = world();
  expect(await w.run("outcomes")).toBe(0);
  const said = w.output();
  expect(said).toContain("Shipped: 1, dropped: 1, open: 1");
  expect(said).toContain("#4 dropped: Dropped idea");
});
