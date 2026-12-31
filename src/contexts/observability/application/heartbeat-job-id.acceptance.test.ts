import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runHeartbeat } from "./heartbeat";

const NOW = Date.parse("2026-12-22T10:01:00Z");
const DIR = "/home/.shipwright/heartbeats";
const FRESH = JSON.stringify({ updated_at: "2026-12-22T10:00:00Z" });
const BAD = [
  "../../z",
  "../z",
  "a/b",
  "/tmp/z",
  ".",
  "..",
  ".hidden",
  "a b",
  "a\\b",
  "job\n",
  "a*b",
];

async function run(args: string[], files: Record<string, string> = {}) {
  const fake = fakeWorkspace({ files });
  const code = await runHeartbeat(args, fake.ws, fake.io, NOW);
  return { code, text: fake.output() + fake.errors(), files: fake.files };
}

/** The message may show the id as typed or escaped. */
const names = (text: string, id: string) =>
  text.includes(id) || text.includes(JSON.stringify(id).slice(1, -1));

describe("heartbeat job id", () => {
  test.each(BAD)("AC-1: write refuses %j and writes no file", async (id) => {
    const got = await run(["write", id, "--stage", "build"]);
    expect(got.code).not.toBe(0);
    expect(names(got.text, id)).toBe(true);
    expect([...got.files.keys()]).toEqual([]);
  });

  test.each(BAD)("AC-2: check and clear refuse %j", async (id) => {
    const path = `${DIR}/${id}.json`;
    for (const command of ["check", "clear"]) {
      const got = await run([command, id], { [path]: FRESH });
      expect(got.code).not.toBe(0);
      expect(names(got.text, id)).toBe(true);
      expect(got.text).not.toContain("alive");
      expect(got.text).not.toContain("No heartbeat found");
      expect(got.files.get(path)).toBe(FRESH);
    }
  });

  test.each(["job-1", "A_7.v2", "a..b", "_x"])(
    "AC-3: %s works as before, but not with a leading dot",
    async (id) => {
      const { ws, io, files } = fakeWorkspace();
      const path = `${DIR}/${id}.json`;
      expect(await runHeartbeat(["write", id, "--stage", "build"], ws, io, NOW)).toBe(0);
      expect(JSON.parse(files.get(path) ?? "{}").stage).toBe("build");
      expect(await runHeartbeat(["check", id], ws, io, NOW)).toBe(0);
      expect(await runHeartbeat(["clear", id], ws, io, NOW)).toBe(0);
      expect(files.has(path)).toBe(false);
      expect(await runHeartbeat(["write", `.${id}`], ws, io, NOW)).not.toBe(0);
      expect([...files.keys()]).toEqual([]);
    },
  );
});
