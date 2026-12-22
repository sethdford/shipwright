import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { type HygienePort, runHygiene } from "./hygiene";

const LOST = Array.from({ length: 25 }, (_, i) => `function lost${i}() {}`).join("\n");

function repo(readable = true) {
  const said: string[] = [];
  const written = new Map<string, string>();
  const files = [
    { path: "README.md", text: "" },
    { path: "src/a.ts", text: LOST },
    { path: "package.json", text: '{"dependencies":{"unused-one":"1"}}' },
  ];
  const port: HygienePort = {
    repoRoot: () => "/repo",
    nowIso: () => "2026-12-22T00:00:00Z",
    trackedFiles: async () =>
      readable ? ok(files) : err({ kind: "failed", message: "not a git repository" }),
    writeReportFile: async (path, text) => {
      written.set(path, text);
      return `/repo/${path}`;
    },
  };
  const line = (text: string) => void said.push(text);
  const ask = async (...args: string[]) => {
    const code = await runHygiene(args, port, { out: line, err: line });
    return { code, text: said.splice(0).join("\n") };
  };
  return { ask, written };
}

describe("hygiene", () => {
  test("each command says what it found", async () => {
    const { ask } = repo();
    expect((await ask("structure")).text).toContain("Missing: .gitignore, tests");
    expect((await ask("naming")).text).toContain("0 file name(s)");
    const dead = await ask("dead-code");
    expect(dead.text).toContain("25 function(s)");
    expect(dead.text).toContain("and 5 more");
    expect((await ask("dependencies")).text).toContain("unused-one");
  });

  test("reports are saved", async () => {
    const { ask, written } = repo();
    expect((await ask("report")).code).toBe(0);
    expect((await ask("platform-refactor")).code).toBe(0);
    expect([...written.keys()]).toEqual([
      ".claude/hygiene-report.json",
      ".claude/platform-hygiene.json",
    ]);
  });

  test("nothing is reported about files that it could not read", async () => {
    const { ask, written } = repo(false);
    const answer = await ask("report");
    expect(answer).toEqual({ code: 1, text: "Nothing was inspected: not a git repository" });
    expect(written.size).toBe(0);
    expect((await ask("sweep")).code).toBe(1);
    expect((await ask()).code).toBe(0);
  });
});
