import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runChangelog } from "./changelog";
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
    expect(await runChangelog([], ws, io)).toBe(0);
    expect(ran.find((argv) => argv[1] === "log")?.some((a) => a.includes(".."))).toBe(false);
    expect(output()).toContain("add a | b");
  });

  test("come as markdown, JSON or the text of a GitHub release", async () => {
    const { ws, io, output, errors } = repo(LOG, "v1.0.0");
    await runChangelog(["preview", "--format", "json"], ws, io);
    expect(JSON.parse(output())).toMatchObject({ version: "v1.1.0", bump: "minor" });
    await runChangelog(["preview", "--format", "github"], ws, io);
    expect(output()).not.toContain("v1.1.0 (");
    expect(await runChangelog(["preview", "--format", "pdf"], ws, io)).toBe(1);
    expect(errors()).toContain("Unknown format: pdf");
    await runChangelog(["formats"], ws, io);
    expect(output()).toContain("markdown, json, github");
  });

  test("are added on top of the file once", async () => {
    const files = { "/repo/CHANGELOG.md": "# Changelog\n\n## [v1.0.0]\n\nold\n" };
    const { ws, io, files: disk, output } = repo(LOG, "v1.0.0", files);
    await runChangelog(["generate"], ws, io);
    await runChangelog(["generate"], ws, io);
    expect(output()).toContain("has these notes already");
    const text = disk.get("/repo/CHANGELOG.md") ?? "";
    expect(text.match(/^# Changelog$/gm)).toHaveLength(1);
    expect(text.match(/add a \| b/g)).toHaveLength(1);
    expect(text.indexOf("add a | b")).toBeLessThan(text.indexOf("old"));
  });

  test("name the breaking changes", async () => {
    const { ws, io, output } = repo([commit("c", "feat!: drop v1")], "v1.0.0");
    await runChangelog(["migrate"], ws, io);
    expect(output()).toContain("drop v1");
    await runChangelog(["version"], ws, io);
    expect(output()).toContain("Next version: v2.0.0");
    const calm = repo(LOG);
    await runChangelog(["migrate"], calm.ws, calm.io);
    expect(calm.output()).toContain("No breaking changes");
  });

  test("say when git cannot answer, and refuse an unknown word", async () => {
    const { ws, io, errors, output } = fakeWorkspace({
      answer: () => ({ exitCode: 128, stderr: "not a git repository" }),
    });
    expect(await runChangelog([], ws, io)).toBe(1);
    expect(errors()).toContain("not a git repository");
    expect(await runChangelog(["publish"], ws, io)).toBe(1);
    expect(await runChangelog(["help"], ws, io)).toBe(0);
    expect(output()).toContain("--format");
  });
});
