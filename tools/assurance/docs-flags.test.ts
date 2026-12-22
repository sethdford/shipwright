import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { commands, findCommand } from "../../src/cli/commands";
import { main } from "../../src/main";
import { createTestEnv } from "../../src/testing/test-env";

const ROOT = resolve(import.meta.dir, "../..");
const TREES = ["README.md", "docs", "website/src", "website/public", ".github", "scripts", "demo"];
const HISTORY =
  /CHANGELOG|docs\/(plans|superpowers|research|tmux-research)|legacy-guide|-test\.sh$/;
/** Names of things that are not the `shipwright <command>` they look like. */
const NOT_A_COMMAND = [
  "scripts/sw-fleet-discover.sh", // `fleet discover` runs this script, with flags of its own
  "scripts/update-version.sh", // a pattern that rewrites old README text
];
const CALL =
  /(?:shipwright|\bsw) ([a-z][a-z0-9-]+)((?: (?:"[^"]*"|<[^>]+>|\$\([^)]*\)|[^\s`|;&)#<>"$]+))*)/g;

async function documented(name: string): Promise<string> {
  const env = createTestEnv();
  const lines: string[] = [];
  const io = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
  const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
  await main([name, "--help"], io, commands, undefined, vars).finally(() => env.cleanup());
  const command = findCommand(name);
  return [command?.usage, ...(command?.moreFlags ?? []), ...lines, "--help"].join("\n");
}

function* callsIn(file: string): Generator<{ command: string; flags: readonly string[] }> {
  for (const [, name = "", rest = ""] of readFileSync(join(ROOT, file), "utf8").matchAll(CALL)) {
    const command = findCommand(name)?.name;
    const flags = rest.replace(/"[^"]*"|\$\([^)]*\)/g, "").match(/(?<=\s)--[a-z][a-z0-9-]*/g) ?? [];
    if (command && flags.length > 0) yield { command, flags };
  }
}

test("docs, workflows and scripts only show flags the commands accept", async () => {
  const listed = Bun.spawnSync(["git", "ls-files", ...TREES], { cwd: ROOT }).stdout.toString();
  const files = listed
    .split("\n")
    .filter((f) => /\.(md|mdx|ya?ml|sh|txt)$/.test(f) && !HISTORY.test(f))
    .filter((f) => !NOT_A_COMMAND.includes(f));
  expect(files.length).toBeGreaterThan(100);
  const known = new Map<string, string>();
  const wrong: string[] = [];
  for (const file of files) {
    for (const { command, flags } of callsIn(file)) {
      if (!known.has(command)) known.set(command, await documented(command));
      for (const f of flags) {
        if (!known.get(command)?.includes(f)) wrong.push(`${file}: shipwright ${command} ${f}`);
      }
    }
  }
  expect(wrong).toEqual([]);
});
