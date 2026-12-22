import { describe, expect, test } from "bun:test";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { type IssueSource, readAssignment } from "./pipeline-issue";

const ISSUE = { number: 7, title: "Add limits", body: "At most 5.", labels: ["feature"] };
const REFUSED: AdapterError = { kind: "transient", message: "HTTP 502: Bad Gateway" };

function setup(failures: readonly AdapterError[], goal = "", signedIn = true) {
  const waits: number[] = [];
  const said: string[] = [];
  let reads = 0;
  const githubReader = {
    isAvailable: async () => signedIn,
    getIssue: async () => {
      const failure = failures[reads++];
      return failure ? err(failure) : ok(ISSUE);
    },
  };
  const sleep = async (ms: number) => void waits.push(ms);
  const source: IssueSource = {
    opts: { noGithub: false },
    ports: { githubReader, sleep },
    emit: (line) => said.push(line),
  };
  const state = { goal, issueBody: "", issueLabels: ["p1"], issueNumber: "7" } as const;
  const run = async () => {
    const res = await readAssignment(state as unknown as PipelineState, source);
    return res.ok ? res.value : `${res.error.kind}: ${res.error.message}`;
  };
  return { run, waits, said, reads: () => reads };
}

describe("reading the issue of a run", () => {
  const whole = { goal: "Add limits", body: "At most 5.", labels: ["p1", "feature"] };

  test("asks again when GitHub refuses once or twice", async () => {
    const s = setup([REFUSED, REFUSED]);
    expect(await s.run()).toEqual(whole);
    expect(s.waits).toEqual([2000, 4000]);
  });

  test("ends the run when nobody can say what to build", async () => {
    const s = setup([REFUSED, REFUSED, REFUSED]);
    expect(await s.run()).toBe("transient: issue #7 could not be read: HTTP 502: Bad Gateway");
    expect(s.reads()).toBe(3);
    expect(await setup([], "", false).run()).toContain("not signed in");
  });

  test("does not ask again for an issue that does not exist", async () => {
    const s = setup([{ kind: "not_found", message: "no issue 7" }]);
    expect(await s.run()).toContain("no issue 7");
    expect(s.reads()).toBe(1);
  });

  test("goes on, aloud, with a goal that a person typed", async () => {
    const s = setup([REFUSED, REFUSED, REFUSED], "Cap it at 5");
    expect(await s.run()).toEqual({ goal: "Cap it at 5", body: "", labels: ["p1"] });
    expect(s.said.join()).toContain("going on with the goal alone");
  });
});
