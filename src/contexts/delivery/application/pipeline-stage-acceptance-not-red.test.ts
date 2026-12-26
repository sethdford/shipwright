import { describe, expect, test } from "bun:test";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import type { PipelineState } from "../domain/pipeline-types";
import { prepareAcceptance } from "./pipeline-stage-acceptance";
import type { StageContext } from "./pipeline-stage-intake";

const STATE = { goal: "Add slugify", issueBody: "Dashes", issueNumber: "7" } as PipelineState;

function ctxWith(acceptance: ReturnType<typeof fakeAcceptance>, mode?: "warn" | "enforce") {
  const lines: string[] = [];
  const ctx = {
    repoRoot: "/repo",
    opts: { model: "opus", acceptanceMode: mode },
    ports: {
      acceptance,
      git: { detectFormatCmd: async () => "" },
      costs: { record: async () => undefined },
    },
    emit: (l: string) => lines.push(l),
  } as unknown as StageContext;
  return { ctx, lines };
}

async function stopMessage(detail: string): Promise<string> {
  const acc = fakeAcceptance({ prepared: { status: "failed" as const, detail } });
  const r = await prepareAcceptance(STATE, ctxWith(acc).ctx, "bun test");
  if (r.ok) throw new Error("expected the run to stop");
  return r.error.message;
}

const tellsWhatToDo = (m: string) => /--acceptance warn|acceptance criteria/i.test(m);
const lastLine = (m: string) => m.trim().split("\n").at(-1) ?? "";

describe("a build that proved no test red says what a person must do", () => {
  test("AC-1: an empty detail still ends with a concrete step, not the bare line", async () => {
    const m = await stopMessage("");
    expect(m).toContain("no acceptance test could be proven red");
    expect(tellsWhatToDo(lastLine(m))).toBe(true);
  });

  test("AC-1: a detail that names a cause keeps it and still ends with a step", async () => {
    for (const detail of [
      "attempt 1: writer timed out\nattempt 2: writer timed out",
      "already passes",
    ]) {
      const m = await stopMessage(detail);
      expect(m).toContain(detail.split("\n")[0] as string);
      expect(tellsWhatToDo(lastLine(m))).toBe(true);
    }
  });

  test("AC-2: the first line names the cause, so different causes read differently", async () => {
    const timeout = await stopMessage("attempt 1: writer timed out\nattempt 2: writer timed out");
    const rejected = await stopMessage(
      "attempt 1: rejected: ✗ tests/a.test.ts | outside the test paths",
    );
    const first = (m: string) => m.split("\n")[0] as string;
    expect(first(timeout).toLowerCase()).toContain("timed out");
    expect(first(timeout)).not.toBe(first(rejected));
    expect(first(timeout)).toContain("no acceptance test could be proven red");
  });

  test("AC-3: warn mode still builds without tests, and says the same step", async () => {
    const acc = fakeAcceptance({ prepared: { status: "failed" as const, detail: "" } });
    const { ctx, lines } = ctxWith(acc, "warn");
    const r = await prepareAcceptance(STATE, ctx, "bun test");
    expect(r.ok && r.value.tests).toEqual([]);
    expect(lines.join("\n")).toContain("no acceptance test could be proven red");
    expect(lines.join("\n")).toContain("warn mode");
    expect(tellsWhatToDo(lines.join("\n"))).toBe(true);
  });
});
