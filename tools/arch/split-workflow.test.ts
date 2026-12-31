import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createTestEnv } from "../../src/testing/test-env";

// ADR-0064: the steps of the workflows that split an issue and ask for its budget, run for real with
// bash. `gh`, `bun`, `shipwright` and the comment reader are stand-ins.
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const workflow = (name: string) =>
  parse(readFileSync(join(REPO, `.github/workflows/${name}.yml`), "utf8")).jobs;
const pipeline = workflow("shipwright-pipeline");
const dispatch = workflow("shipwright-dispatch");

type Step = { readonly name?: string; readonly run?: string };
function script(steps: readonly Step[], name: string): string {
  const found = steps.find((s) => s.name === name)?.run;
  if (found === undefined) throw new Error(`no run script for step: ${name}`);
  return found;
}

interface Given {
  readonly labels?: readonly string[] | null;
  /** Exit code of `bun` and `shipwright`. */
  readonly answers?: number;
  readonly by?: string;
  readonly writes?: "refused";
  readonly state?: "OPEN" | "CLOSED";
}

function runStep(body: string, given: Given) {
  const env = createTestEnv();
  try {
    const at = (path: string) => join(env.root, path);
    const exec = (path: string, text: string) => {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), `#!/usr/bin/env bash\n${text}\n`);
      chmodSync(at(path), 0o755);
    };
    const { labels = [], answers = 0 } = given;
    const names = JSON.stringify({
      state: given.state,
      labels: (labels ?? []).map((name) => ({ name })),
    });
    const read = `if [[ "$*" == *--jq* ]]; then jq -cr "\${@: -1}" <<<'${names}'; else echo '${names}'; fi`;
    const view = labels === null ? "exit 1" : read;
    const write = `echo "gh $*" >> calls; exit ${given.writes === "refused" ? 1 : 0}`;
    exec("bin/gh", `if [[ "$2" == view ]]; then ${view}; else ${write}; fi`);
    for (const tool of ["bun", "shipwright"])
      exec(`bin/${tool}`, `echo "${tool} $*" >> calls; echo "the answer"; exit ${answers}`);
    exec("scripts/ci/bot-comments.sh", "echo '[]'");
    writeFileSync(at("step.sh"), body);
    writeFileSync(at("calls"), "");
    writeFileSync(at("out"), "");
    const done = Bun.spawnSync(["bash", "-eo", "pipefail", at("step.sh")], {
      cwd: env.root,
      env: {
        PATH: `${at("bin")}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`,
        GITHUB_OUTPUT: at("out"),
        ISSUE_NUMBER: "7",
        TRIGGERED_BY: given.by ?? "github-actions[bot]",
      },
    });
    const lines = (file: string) => readFileSync(at(file), "utf8").split("\n").filter(Boolean);
    return { code: done.exitCode, out: lines("out"), calls: lines("calls") };
  } finally {
    env.cleanup();
  }
}

describe("a closed issue", () => {
  const steps: readonly (Step & { readonly if?: string })[] = pipeline.triage.steps;

  test("is found first, and every later step of triage waits for the answer", () => {
    expect(steps[0]?.name).toBe("Refuse closed issues");
    // The others need a verdict of triage, which a closed issue never gets.
    const asks = /steps\.state\.outputs\.open == 'true'|steps\.triage\.outputs\.approved == '/;
    expect(steps.slice(1).filter((s) => !asks.test(s.if ?? ""))).toEqual([]);
    expect(pipeline.pipeline.if).toContain("needs.triage.outputs.approved == 'true'");
  });

  test("says so without failing, and a state that cannot be read fails", () => {
    const refuse = script(steps, "Refuse closed issues");
    expect(runStep(refuse, { state: "OPEN" }).out).toEqual(["open=true"]);
    expect(runStep(refuse, { state: "CLOSED" })).toMatchObject({ code: 0, out: ["open=false"] });
    expect(runStep(refuse, { labels: null })).toMatchObject({ code: 1, out: [] });
  });
});

describe("the split job", () => {
  const look = script(pipeline.triage.steps, "Look for the label that allows a split");
  const split = script(pipeline.split.steps, "Split the issue");

  test("only a person's label, or a split that is under way, sends an issue there", () => {
    expect(runStep(look, { labels: ["shipwright"] }).out).toEqual(["asked=false"]);
    expect(runStep(look, { labels: ["Split:OK"] }).out).toEqual(["asked=true"]);
    expect(runStep(look, { labels: ["split:parent"] }).out).toEqual(["asked=true"]);
    expect(runStep(look, { labels: ["split:piece"] }).out).toEqual(["asked=false"]);
    expect(runStep(look, { labels: null })).toMatchObject({ code: 1, out: [] });
  });

  test("without the answer yes no machine is started for it, and the pipeline goes on", () => {
    expect(pipeline.triage.outputs.split_asked).toBe("$" + "{{ steps.allowed.outputs.asked }}");
    expect(pipeline.split.needs).toBe("triage");
    expect(pipeline.split.if).toContain("needs.triage.outputs.split_asked == 'true'");
    expect(pipeline.pipeline.if).toContain("needs.split.result == 'skipped'");
  });

  test("an issue that was split is not built whole, and a failure is no answer", () => {
    const yes = runStep(split, { answers: 0 });
    expect(yes).toMatchObject({ code: 0, out: ["split=true"] });
    expect(yes.calls).toEqual(["bun src/cli.ts decompose split 7"]);
    expect(runStep(split, { answers: 3 })).toMatchObject({ code: 0, out: ["split=false"] });
    expect(runStep(split, { answers: 1 })).toMatchObject({ code: 1, out: [] });
    expect(runStep(split, { answers: 137 })).toMatchObject({ code: 1, out: [] });
  });

  test("the pipeline job waits for it", () => {
    expect(pipeline.pipeline.needs).toEqual(["triage", "split"]);
    expect(pipeline.pipeline.if).toContain("needs.split.outputs.split != 'true'");
    expect(pipeline["ask-for-retry"].needs).toContain("split");
  });
});

describe("the budget of a split issue", () => {
  const claim = script(pipeline.pipeline.steps, "Check claim lock and pipeline start cap");
  const piece = ["shipwright", "split:piece"];

  test("is asked for a piece that the bot started, and for nothing else", () => {
    const asked = runStep(claim, { labels: piece });
    expect(asked).toMatchObject({ code: 0, out: ["skip=false"] });
    expect(asked.calls).toEqual(["shipwright decompose afford 7"]);
    for (const other of [{ labels: ["shipwright"] }, { labels: piece, by: "somebody" }]) {
      expect(runStep(claim, { ...other, answers: 3 })).toEqual({
        code: 0,
        out: ["skip=false"],
        calls: [],
      });
    }
  });

  test("when it is spent the piece says so and nothing runs", () => {
    const spent = runStep(claim, { labels: piece, answers: 3 });
    expect(spent).toMatchObject({ code: 0, out: ["skip=true"] });
    expect(spent.calls.slice(1)).toEqual([
      "gh issue comment 7 --body the answer",
      "gh issue edit 7 --add-label shipwright-stuck",
    ]);
    const silent = runStep(claim, { labels: piece, answers: 3, writes: "refused" });
    expect(silent).toMatchObject({ code: 1, out: ["skip=true"] });
  });

  test("an unknown total starts nothing", () => {
    expect(runStep(claim, { labels: piece, answers: 1 })).toMatchObject({
      code: 1,
      out: ["skip=true"],
    });
  });
});

test("the next pieces are started before the queue is read, and never hold it up", () => {
  expect(dispatch.dispatch.needs).toBe("advance-splits");
  expect(dispatch.dispatch.if).toBe("$" + "{{ !cancelled() }}");
  const steps = dispatch["advance-splits"].steps;
  expect(script(steps, "Start the next piece of each")).toContain("decompose advance");
});
