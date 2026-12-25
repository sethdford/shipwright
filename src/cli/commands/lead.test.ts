import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../shared/kernel/ports";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { leadCommand } from "./lead";

async function approve(gitName: string | null, ...more: readonly string[]) {
  const files = new Map([["dag.json", '{"goalId":"g","specFingerprint":"s","nodes":[]}']]);
  const ws = {
    readText: async (path: string) => files.get(path) ?? null,
    writeText: async (path: string, text: string) => void files.set(path, text),
    run: async () => ({ exitCode: gitName ? 0 : 1, stdout: `${gitName ?? ""}\n`, stderr: "" }),
  } as unknown as WorkspaceStore;
  const io = captureIO();
  const code = await leadCommand.run(
    ["approve", "--spec", "dag.json", ...more],
    commandContext(io, undefined, {}, undefined, { workspace: ws }),
  );
  return {
    code,
    by: JSON.parse(files.get("dag.json") ?? "{}").approvedBy,
    err: io.errLines.join(),
  };
}

test("an approval names the person who gave it", async () => {
  expect(await approve("Ann Lee")).toMatchObject({ code: 0, by: "Ann Lee" });
  expect(await approve("Ann Lee", "--actor", "bo")).toMatchObject({ code: 0, by: "bo" });
});

test("an approval by nobody is not written down", async () => {
  const { code, by, err } = await approve(null);
  expect({ code, by }).toEqual({ code: 1, by: undefined });
  expect(err).toContain("--actor");
});
