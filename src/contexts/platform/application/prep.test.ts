import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runPrep } from "./prep";

function project(start: Record<string, string>) {
  const files = new Map(Object.entries(start).map(([name, text]) => [`/p/${name}`, text]));
  const ws = {
    cwd: "/p",
    readText: async (path: string) => files.get(path) ?? null,
    writeText: async (path: string, text: string) => void files.set(path, text),
    exists: async (path: string) => files.has(path),
    listDir: async () => [...files.keys()].map((path) => path.slice(3).split("/")[0] ?? ""),
  } as unknown as WorkspaceStore;
  const prep = async (...args: string[]) => {
    const said: string[] = [];
    const say = (line: string) => void said.push(line);
    expect(await runPrep(args, ws, { out: say, err: say })).toBe(0);
    return said.join("\n");
  };
  return { files, prep };
}

test("prep writes only commands that the project has, and says when there is no test command", async () => {
  const { files, prep } = project({ "app.py": "print(1)" });
  expect(await prep()).toContain("No test command found");
  const written = [...files].filter(([path]) => path.includes(".claude")).map(([, text]) => text);
  expect(written.join("\n")).not.toMatch(/make|pytest|ruff|null/);
  expect(files.get("/p/.claude/CLAUDE.md")).toContain("- Test: none found in this project");
  const audit = await prep("--check");
  expect(audit).toContain("no test command is given");
  expect(audit).not.toContain("100/100");
});

test("prep --check finds a command that the project does not have", async () => {
  const { files, prep } = project({ "package.json": '{"scripts":{"test":"jest"}}' });
  await prep();
  expect(JSON.parse(files.get("/p/.claude/settings.json") ?? "").permissions.allow).toEqual([
    "Bash(npm test)",
    "Read",
    "Edit",
  ]);
  expect(await prep("--check")).toContain("100/100 (Grade A)");
  files.set("/p/.claude/CLAUDE.md", "- Test: `npm test`\n- Build: `npm run check`\n");
  const audit = await prep("--check");
  expect(audit).toContain("83/100");
  expect(audit).toContain("npm run check: package.json has no script check");
});

test("prep --check names the files that are missing", async () => {
  expect(await project({}).prep("--check")).toContain("missing: /p/.claude/settings.json");
});
