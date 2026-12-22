import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findCommand } from "../../src/cli/commands";
import { runCli } from "./run-cli";

const ROOT = resolve(import.meta.dir, "../..");
const TREES = ["README.md", "docs", "website/src", "website/public", ".github", "scripts", "demo"];
const HISTORY =
  /CHANGELOG|docs\/(plans|superpowers|research|tmux-research)|legacy-guide|-test\.sh$/;
/** The subcommands a usage line lists as `<plan|verify|help>`, or null for a command without any. */
function subcommandsOf(name: string): readonly string[] | null {
  const command = findCommand(name);
  const [, list] = command?.usage.match(/shipwright [a-z-]+ <([a-z-]+(?:\|[a-z-]+)+)>/) ?? [];
  return list ? [...list.split("|"), ...(command?.subcommands ?? [])] : null;
}

/** Names of things that are not the `shipwright <command>` they look like. */
const NOT_A_COMMAND = [
  "scripts/sw-fleet-discover.sh", // `fleet discover` runs this script, with flags of its own
  "scripts/lib/pipeline-base-proof.sh", // the old bash pipeline, with subcommands of its own
  "scripts/lib/pipeline-commands.sh", // the old bash pipeline, with subcommands of its own
  "scripts/update-version.sh", // a pattern that rewrites old README text
];
/** `shipwright x`, `"$SCRIPT_DIR/sw" x` and `bun src/cli.ts x`. */
const CALL =
  /(?:shipwright|\bsw"?|src\/cli\.ts"?) ([a-z][a-z0-9-]+)((?: (?:"[^"]*"|<[^>]+>|\$\([^)]*\)|[^\s`|;&)#<>"$]+))*)/g;

async function documented(name: string): Promise<string> {
  const { text } = await runCli([name, "--help"]);
  const command = findCommand(name);
  return [command?.usage, ...(command?.moreFlags ?? []), text, "--help"].join("\n");
}

interface Call {
  readonly command: string;
  readonly flags: readonly string[];
  /** The first word after the command, e.g. `plan`. */
  readonly sub: string | undefined;
}

function* callsIn(file: string): Generator<Call> {
  for (const [, name = "", rest = ""] of readFileSync(join(ROOT, file), "utf8").matchAll(CALL)) {
    const command = findCommand(name)?.name;
    const flags = rest.replace(/"[^"]*"|\$\([^)]*\)/g, "").match(/(?<=\s)--[a-z][a-z0-9-]*/g) ?? [];
    const sub = rest.match(/^ ([a-z][a-z-]+)(?=\s|$)/)?.[1];
    if (command && (flags.length > 0 || sub)) yield { command, flags, sub };
  }
}

function documentedFiles(): readonly string[] {
  const listed = Bun.spawnSync(["git", "ls-files", ...TREES], { cwd: ROOT }).stdout.toString();
  return listed
    .split("\n")
    .filter((f) => /\.(md|mdx|ya?ml|sh|txt)$/.test(f) && !HISTORY.test(f))
    .filter((f) => !NOT_A_COMMAND.includes(f));
}

test("docs, workflows and scripts only show flags the commands accept", async () => {
  const files = documentedFiles();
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

test("docs, workflows and scripts only show subcommands that exist", () => {
  const wrong: string[] = [];
  for (const file of documentedFiles()) {
    for (const { command, sub } of callsIn(file)) {
      const known = subcommandsOf(command);
      if (sub && known && !known.includes(sub)) wrong.push(`${file}: shipwright ${command} ${sub}`);
    }
  }
  expect(wrong).toEqual([]);
});
