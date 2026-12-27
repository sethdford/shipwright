import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runRelease } from "./release";

const commit = (sha: string, subject: string, body = "") =>
  `${[sha, "Ann", "2026-12-01", subject, body].join("\u001f")}\u001e`;
const LOG = [commit("aaa1111", "feat: add a | b"), commit("bbb2222", "fix: x", "two\nlines")];

function repo(log: readonly string[], tag?: string, files: Record<string, string> = {}) {
  return fakeWorkspace({
    files,
    answer: (argv) => {
      if (argv[1] === "describe") return tag ? { stdout: `${tag}\n` } : { exitCode: 128 };
      if (argv[1] === "log") return { stdout: log.join("\n") };
      return argv[1] === "rev-list" ? { stdout: `${log.length}\n` } : undefined;
    },
  });
}

describe("release notes", () => {
  test("read only what came after the last release", async () => {
    const { ws, io, ran, output } = repo(LOG, "v1.2.3");
    expect(await runRelease(["changelog"], ws, io)).toBe(0);
    expect(ran.find((argv) => argv[1] === "log")).toContain("v1.2.3..HEAD");
    expect(output()).toContain("from v1.2.3 to v1.3.0");
    expect(await runRelease(["status"], ws, io)).toBe(0);
    expect(output()).toContain("v1.2.3");
  });

  test("read everything before the first release", async () => {
    const { ws, io, ran, output } = repo(LOG);
    expect(await runRelease(["changelog"], ws, io)).toBe(0);
    expect(ran.find((argv) => argv[1] === "log")?.some((a) => a.includes(".."))).toBe(false);
    expect(output()).toContain("add a | b");
  });

  test("name the breaking changes", async () => {
    const { ws, io, output } = repo([commit("c", "feat!: drop v1")], "v1.0.0");
    await runRelease(["changelog"], ws, io);
    const notes = output();
    expect(notes).toContain("drop v1");
    expect(notes).toContain("to v2.0.0");
  });

  test("say when git cannot answer", async () => {
    const { ws, io } = fakeWorkspace({
      answer: () => ({ exitCode: 128, stderr: "not a git repository" }),
    });
    await expect(runRelease(["changelog"], ws, io)).rejects.toThrow("not a git repository");
  });
});
