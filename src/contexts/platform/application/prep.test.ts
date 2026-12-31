import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { factsWorld } from "../../../testing/facts-world";
import type { Script } from "../../../testing/fake-env-ports";
import { FACTS_PATH } from "../domain/repo-facts";
import { runPrep } from "./prep";

function project(start: Record<string, string>, script: Script = {}) {
  const { f, ports } = factsWorld(start, script);
  const files = f.tree("/p");
  const inner = (path: string) => path.slice(3);
  const ws = {
    cwd: "/p",
    readText: async (path: string) => files.get(inner(path)) ?? null,
    writeText: async (path: string, text: string) => void files.set(inner(path), text),
    exists: async (path: string) => files.has(inner(path)),
    listDir: async () => [...files.keys()].map((path) => path.split("/")[0] ?? ""),
  } as unknown as WorkspaceStore;
  const run = async (...args: string[]) => {
    const said: string[] = [];
    const say = (line: string) => void said.push(line);
    const code = await runPrep(args, ws, { out: say, err: say }, () => ports);
    return { code, said: said.join("\n") };
  };
  const prep = async (...args: string[]) => (await run(...args)).said;
  return { files, prep, run };
}

const NODE = { "package.json": '{"scripts":{"test":"jest","lint":"eslint ."}}' };
const works = {
  "node --version": { stdout: "v22" },
  "npm install --no-package-lock": {},
  "npm test": {},
};

test("prep writes only commands that ran, with the facts beside them", async () => {
  const { files, prep } = project(NODE, works);
  const said = await prep();
  expect(said).toContain("✓ test: npm test");
  expect(said).toContain("✗ lint: npm run lint: ended with 127");
  const guide = files.get(".claude/CLAUDE.md") ?? "";
  expect(guide).toContain("- Test: `npm test`");
  expect(guide).toContain("- Lint: none that works in a clean copy");
  expect(guide).not.toContain("npm run lint");
  const settings = JSON.parse(files.get(".claude/settings.json") ?? "");
  expect(settings.permissions.allow).toEqual(["Bash(npm test)", "Read", "Edit"]);
  expect(files.get(FACTS_PATH)).toContain('"command": "npm test"');
  expect(await prep("--check")).toContain("100/100 (Grade A)");
});

test("prep --check does not count what nobody ran, or what changed since", async () => {
  const { files, prep } = project(NODE, works);
  expect(await prep("--no-run")).not.toContain("✓");
  expect(files.get(".claude/CLAUDE.md")).toContain("- Test: `npm test` (not run yet)");
  const audit = await prep("--check");
  expect(audit).toContain("npm test: nobody ran it");
  expect(audit).toContain("67/100");
  await prep("--force");
  files.set("package.json", '{"scripts":{"test":"vitest"}}');
  expect(await prep("--check")).toContain("npm test: package.json changed since it was run");
});

test("prep says that there is no test command, and guesses none", async () => {
  const { files, prep } = project({ "app.py": "print(1)" });
  expect(await prep()).toContain("No test command works here yet");
  const written = [...files].filter(([path]) => path.includes(".claude")).map(([, text]) => text);
  expect(written.join("\n")).not.toMatch(/make|pytest|ruff|null/);
  expect(await prep("--check")).toContain("no test command is given");
});

test("prep writes nothing for a repository that cannot be set up", async () => {
  const { files, run } = project(NODE, {
    ...works,
    "npm install --no-package-lock": { exitCode: 1, stderr: "E404" },
  });
  const { code, said } = await run();
  expect(code).toBe(1);
  expect(said).toContain("cannot be set up");
  expect([...files.keys()]).toEqual(["package.json"]);
});

test("prep only looks commands up when there is no commit to copy", async () => {
  const { files, prep } = project(NODE, { ...works, "git rev-parse HEAD": { exitCode: 128 } });
  expect(await prep()).toContain("The commands were not run");
  expect(files.get(".claude/CLAUDE.md")).toContain("(not run yet)");
  expect(files.has(FACTS_PATH)).toBe(false);
});

test("prep --check finds a command that the project does not have, and missing files", async () => {
  const { files, prep } = project(NODE, works);
  files.set(".claude/CLAUDE.md", "- Test: `npm test`\n- Build: `npm run build`\n");
  const audit = await prep("--check");
  expect(audit).toContain("npm run build: package.json has no script build");
  expect(audit).toContain("missing: /p/.claude/settings.json");
});
