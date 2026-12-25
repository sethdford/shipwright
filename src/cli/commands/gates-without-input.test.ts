import { expect, test } from "bun:test";
import { runLead, runSpecChallenge } from "../../contexts/planning";
import { runSatisfix } from "../../contexts/quality";
import type { WorkspaceStore } from "../../shared/kernel/ports";
import { captureIO } from "../../testing/cli-harness";

/** A gate that can't read what it has to judge says so and does not pass. */

const FILES: Readonly<Record<string, string>> = {
  "spec.md": "Postcondition: retries <= 3",
  "spec.json": '{"requirements":[{"id":"REQ-1"}]}',
  "evidence.json": '[{"reqId":"REQ-1","kind":"test","passed":true}]',
  "dag.json": JSON.stringify({
    ...{ goalId: "g", specFingerprint: "s", hitlCheckpoints: [] },
    nodes: [{ targetPaths: ["src/a.ts"] }],
  }),
};

const workspace = (git: { exitCode: number; stdout: string }): WorkspaceStore =>
  ({
    ...{ home: "/h", cwd: "/c", env: {} },
    readText: async (path: string) => FILES[path] ?? null,
    run: async () => ({ ...git, stderr: "", timedOut: false }),
  }) as unknown as WorkspaceStore;

const BROKEN = { exitCode: 128, stdout: "" };
type Gate = (
  args: readonly string[],
  ws: WorkspaceStore,
  io: ReturnType<typeof captureIO>,
) => unknown;

async function outcome(gate: Gate, args: readonly string[], git = BROKEN) {
  const io = captureIO();
  const code = await gate(args, workspace(git), io);
  return { code, out: io.outLines.join(""), err: io.errLines.join("") };
}

test("lead drift does not call a spec in sync when git fails", async () => {
  const drift = ["drift", "--spec", "dag.json", "--base", "nope"];
  const failed = await outcome(runLead, drift);
  expect(failed.code).toBe(1);
  expect(failed.err).toContain("since nope");
  expect((await outcome(runLead, drift, { exitCode: 0, stdout: "src/a.ts\n" })).code).toBe(0);
});

test("spec-sync checks for drift without another word", async () => {
  const changed = { exitCode: 0, stdout: "src/other.ts\n" };
  const told = await outcome(runLead, ["--spec", "dag.json"], changed);
  expect(told.out).toContain("Spec Sync [");
});

test("satisfix does not pass over a diff that it can't read", async () => {
  const args = ["verify", "--spec", "spec.json", "--evidence", "evidence.json"];
  expect((await outcome(runSatisfix, args)).code).toBe(0);
  const failed = await outcome(runSatisfix, [...args, "--diff", "none.diff"]);
  expect(failed.code).toBe(1);
  expect(failed.err).toContain("none.diff");
});

test("spec challenge does not pass when git can't show the changes", async () => {
  const failed = await outcome(runSpecChallenge, ["--spec", "spec.md"]);
  expect(failed.code).toBe(2);
  expect(failed.err).toContain("git cannot show the changes");
});
