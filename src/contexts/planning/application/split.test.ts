import { describe, expect, test } from "bun:test";
import type { DecideRequest } from "../../../shared/kernel/ports";
import { ok } from "../../../shared/kernel/result";
import { sampleDecomposeAnalysis } from "../../../testing/decompose-sample";
import { FakeSplitPort } from "../../../testing/fake-split-port";
import { inOrder } from "../domain/split";
import type { DecomposePort } from "../ports";
import { runDecompose } from "./decompose";

const NO_USAGE = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 1 };

function world(github = new FakeSplitPort({ number: 7, labels: ["shipwright", "split:ok"] })) {
  const { issue_number: _, ...plan } = sampleDecomposeAnalysis(7);
  const seen = { plan, asked: "" };
  const planner = {
    isOffline: () => false,
    readIssue: async () => ok({ title: "A big thing", body: "Do it." }),
    repoFiles: async () => ["src/a.ts"],
    agent: {
      decide: async <T>(req: DecideRequest<T>) => {
        seen.asked = req.instructions;
        return ok({ value: req.schema.parse(seen.plan), usage: NO_USAGE });
      },
    },
  } as unknown as DecomposePort;
  const run = (...args: string[]) => runDecompose(args, planner, "1", () => github);
  return { github, seen, run };
}

/** Issue 7, split into #100, #101 and #102. */
async function split() {
  const w = world();
  expect((await w.run("split", "7")).exitCode).toBe(0);
  return w;
}

describe("decompose split", () => {
  test("files one issue per piece, starts none, and takes the big one out of the queue", async () => {
    const { github, seen } = await split();
    expect(seen.asked).toContain("at most 150 changed lines in 6 files");
    expect([100, 101, 102].map(github.labels)).toEqual(Array(3).fill(["split:piece"]));
    expect(github.labels(7)).toEqual(["split:ok", "split:parent"]);
    const second = github.issues.get(101);
    expect(second?.title).toBe("Subtask 2: Implementation phase (#7, piece 2 of 3)");
    expect(second?.body).toContain("- Core features working");
    expect(second?.body).toContain("Do only this piece");
    expect(second?.body).toContain("tests included, changes at most 150 lines in 6 files");
    expect(second?.body).toContain("<!-- shipwright-piece: parent=7 index=2 of=3 -->");
    expect(github.comments.join()).toContain("1. #100\n2. #101\n3. #102");
  });

  test("a second call changes nothing", async () => {
    const { github, run } = await split();
    expect((await run("split", "7")).stdout).toContain("already split");
    expect(github.issues.size).toBe(4);
  });

  test("an issue that fits one pull request stays whole", async () => {
    const { github, seen, run } = world();
    seen.plan = { ...seen.plan, should_decompose: false, subtasks: [] };
    expect((await run("split", "7")).exitCode).toBe(3);
    expect(github.labels(7)).toEqual(["shipwright", "split:ok"]);
  });

  test("needs a person's label, an open issue, and never splits a piece", async () => {
    const github = new FakeSplitPort(
      { number: 1, labels: ["shipwright"] },
      { number: 2, labels: ["split:ok"], open: false },
      { number: 3, labels: ["split:ok", "split:piece"] },
    );
    const { run } = world(github);
    expect((await run("split", "1")).stderr).toContain("add the label split:ok");
    expect((await run("split", "2")).stderr).toContain("closed");
    expect((await run("split", "3")).stderr).toContain("itself a piece");
    expect((await run("split", "9")).stderr).toContain("no issue #9");
    expect((await run("split", "x")).stderr).toContain("Invalid issue number");
    expect(github.issues.size).toBe(3);
  });

  test("a try that stopped halfway is cleared away by the next one", async () => {
    const { github, run } = world();
    github.failOn = (w) => w === "create 102";
    expect((await run("split", "7")).stderr).toContain("was not split: create 102 refused");
    expect(github.labels(7)).toContain("shipwright");
    expect((await run("advance")).stdout).toContain("No split issue is open");
    github.failOn = () => false;
    expect((await run("split", "7")).exitCode).toBe(0);
    expect([100, 101].map((n) => github.issues.get(n)?.open)).toEqual([false, false]);
    expect((await run("advance")).stdout).toContain("started piece 1 of 3, #102");
  });

  test("files nothing when the intake gate says no, or a piece already runs", async () => {
    const { github, run } = world();
    github.intake = "24 pieces of split issues are already open";
    expect((await run("split", "7")).stderr).toContain("already open");
    expect(github.issues.size).toBe(1);
    const again = await split();
    await again.run("advance");
    await again.github.relabel(7, [], ["split:parent"]);
    expect((await again.run("split", "7")).stderr).toContain("#100 was already started");
  });

  test("each write that GitHub refuses is reported", async () => {
    for (const name of ["ensure labels", "list split:piece", "intake", "relabel 7", "comment 7"]) {
      const { github, run } = world();
      github.failOn = (w) => w === name;
      const res = await run("split", "7");
      expect([name, res.exitCode, res.stderr]).toEqual([name, 1, expect.stringContaining(name)]);
    }
  });
});

test("a piece comes after everything it depends on", () => {
  const [a, b, c] = sampleDecomposeAnalysis(1).subtasks;
  if (!a || !b || !c) throw new Error("no sample");
  const order = inOrder([
    { ...a, title: "last", depends_on: [1, 2] },
    { ...b, title: "middle", depends_on: [2] },
    { ...c, title: "first", depends_on: [] },
  ]);
  expect(order.map((t) => t.title)).toEqual(["first", "middle", "last"]);
});

describe("decompose advance", () => {
  test("runs the pieces one after the other and closes the big issue", async () => {
    const { github, run } = await split();
    for (const [i, piece] of [100, 101, 102].entries()) {
      expect((await run("advance")).stdout).toContain(`started piece ${i + 1} of 3, #${piece}`);
      expect(github.labels(piece)).toEqual(["split:piece", "shipwright", "split:started"]);
      expect((await run("advance")).stdout).toContain(`piece #${piece} is with the pipeline`);
      github.merge(piece);
    }
    expect((await run("advance")).stdout).toContain("all 3 pieces are done; closed");
    expect(github.issues.get(7)).toMatchObject({ open: false, labels: ["split:ok"] });
    expect(github.comments.at(-1)).toContain("for at most $7.00");
    expect((await run("advance")).stdout).toContain("No split issue is open");
  });

  test.each([
    [
      "failed",
      ["split:piece", "split:started", "shipwright", "shipwright-failed"],
      "shipwright-failed",
    ],
    [
      "failed under a daemon",
      ["split:piece", "split:started", "pipeline/failed"],
      "pipeline/failed",
    ],
    ["declined by triage", ["split:piece", "split:started"], "handed piece #100 back"],
  ])("a piece that %s stops the split, and a person is told once", async (_, labels, why) => {
    const { github, run } = await split();
    await run("advance");
    github.put({ number: 100, labels });
    const before = github.comments.length;
    expect((await run("advance")).stdout).toContain(why);
    expect((await run("advance")).stdout).toContain("still waits");
    expect(github.comments.slice(before)).toEqual([expect.stringContaining(why)]);
    expect(github.labels(101)).toEqual(["split:piece"]);
    // Once a person got it merged, the split goes on by itself.
    github.merge(100);
    expect((await run("advance")).stdout).toContain("started piece 2");
    expect(github.labels(7)).not.toContain("split:stuck");
  });

  test("says when a piece waits for a person, and goes on when its run does", async () => {
    const { github, run } = await split();
    await run("advance");
    github.ran(100, 3, true);
    expect((await run("advance")).stdout).toContain("#100 waits for a person");
    github.ran(100, 1);
    expect((await run("advance")).stdout).toContain("is with the pipeline");
    expect(github.labels(7)).not.toContain("split:stuck");
    github.put({ number: 100, labels: ["split:piece", "split:started", "in-progress"] });
    expect((await run("advance")).stdout).toContain("is with the pipeline");
  });

  test("a piece closed as not planned, or lost, waits for a person", async () => {
    const { github, run } = await split();
    github.put({ number: 100, open: false });
    expect((await run("advance")).stdout).toContain("closed without being done");
    github.put({ number: 101, labels: [] });
    expect((await run("advance")).stdout).toContain("not complete");
  });

  test("starts nothing once another run could cross the $36", async () => {
    const { github, run } = await split();
    await run("advance");
    // $1 for the plan, $11.50 told, and $12 for a run that nobody recorded.
    github.ran(100);
    github.merge(100, 11.5);
    const res = await run("advance");
    expect(res.stdout).toContain("$24.50 of its $36");
    expect(res.stdout).toContain("-f issue_number=101");
    expect(github.labels(101)).toEqual(["split:piece"]);
  });

  test("one split issue that cannot be read does not hold up another", async () => {
    const { github, run } = await split();
    github.put({ number: 8, labels: ["split:parent"] });
    github.failOn = (w) => w === "comment 8";
    const res = await run("advance");
    expect(res).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("#8") });
    expect(res.stdout).toContain("started piece 1");
  });

  test("each read or write that GitHub refuses is reported", async () => {
    const names = ["list split:parent", "list split:piece", "relabel 100"];
    for (const name of names) {
      const { github, run } = await split();
      github.failOn = (w) => w === name;
      expect(await run("advance")).toMatchObject({ exitCode: 1, stderr: expect.any(String) });
    }
    for (const name of ["runs", "close 7", "relabel 7"]) {
      const { github, run } = await split();
      await run("advance");
      for (const n of [100, 101, 102]) github.merge(n);
      github.failOn = (w) => w === name;
      expect(await run("advance")).toMatchObject({ exitCode: 1, stderr: expect.any(String) });
    }
  });
});

describe("decompose afford", () => {
  test("yes while a whole run fits, no after that, and always for other issues", async () => {
    const { github, run } = await split();
    await run("advance");
    expect((await run("afford", "7")).stdout).toContain("not a piece");
    github.ran(100, 23);
    expect((await run("afford", "100")).stdout).toContain("$24.00 of $36");
    github.ran(100, 0.01);
    const no = await run("afford", "100");
    expect(no.exitCode).toBe(3);
    expect(no.stdout).toContain("start the run for piece #100 yourself");
  });

  test("an answer it cannot give is a failure, not a yes", async () => {
    const { github, run } = await split();
    await run("advance");
    for (const name of ["runs", "list split:piece"]) {
      github.failOn = (w) => w === name;
      expect((await run("afford", "100")).exitCode).toBe(1);
    }
    github.failOn = () => false;
    github.put({ number: 100, body: "no marker" });
    expect((await run("afford", "100")).stderr).toContain("names no parent");
    expect((await run("afford", "999")).exitCode).toBe(1);
  });

  test("needs GitHub", async () => {
    const offline = { isOffline: () => true } as DecomposePort;
    const res = await runDecompose(["advance"], offline, "1", () => new FakeSplitPort());
    expect(res.stderr).toContain("NO_GITHUB");
  });
});
