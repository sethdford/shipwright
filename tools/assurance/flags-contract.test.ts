import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { commands } from "../../src/cli/commands";
import { main } from "../../src/main";
import { createTestEnv } from "../../src/testing/test-env";
import { commandSources } from "./command-graph";

const ROOT = resolve(import.meta.dir, "../..");
const sources = commandSources();

/** How this code base reads a flag: comparisons, switch cases, lookups and flag tables. */
const READS = [
  /(?:===|!==|case|includes\(|indexOf\(|startsWith\()\s*"(--[a-z][a-z0-9-]*)=?"/g,
  /\w*(?:flag|Flag|val|Val|num|Num)\w*\(\s*(?:args|argv|rest),\s*"(--[a-z][a-z0-9-]*)"/g,
  /^\s+"(--[a-z][a-z0-9-]*)":/gm,
];

/**
 * Flags in code a command reuses from another command, or reads from a file it shares with one.
 * The command itself never passes them on, so it refuses them.
 */
const NOT_OWN: Readonly<Record<string, readonly string[]>> = {
  pause: ["--gate", "--no-github"],
  resume: ["--gate", "--no-github"],
  eval: ["--recursive"],
  guard: ["--recursive"],
  pipeline: [
    "--sigstore",
    "--json",
    "--recursive",
    "--file",
    "--max-mutants",
    "--min-score",
    "--timeout-ms",
  ],
  "mcp-server": ["--sigstore", "--json", "--strict", "--file", "--text", "--min-score"],
  autopilot: [
    "--prove-slo",
    "--observed",
    "--limit",
    "--verify-circuit",
    "--verify-slo",
    "--debits",
    "--credits",
    "--expected-sha256",
  ],
};

function flagsRead(files: readonly string[]): Set<string> {
  const flags = new Set<string>(["--help"]);
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    for (const pattern of READS) for (const m of text.matchAll(pattern)) flags.add(m[1] ?? "");
  }
  return flags;
}

async function run(argv: readonly string[]) {
  const env = createTestEnv();
  const lines: string[] = [];
  const io = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
  try {
    const code = await main(argv, io, commands, undefined, {
      HOME: env.home,
      SHIPWRIGHT_STATE_DIR: env.stateDir,
    });
    return { code, text: lines.join("\n") };
  } finally {
    env.cleanup();
  }
}

describe("every command refuses what it does not understand", () => {
  test("the source map covers every registered command", () => {
    expect(commands.map((c) => c.name).filter((n) => !sources.has(n))).toEqual([]);
  });

  test.each(commands.map((c) => [c.name] as const))("%s refuses a mistyped flag", async (name) => {
    const { code, text } = await run([name, "--definitely-not-a-flag"]);
    // `paused` answers "paused" (0) when it cannot tell: that is its fail-closed answer.
    if (name === "paused") return expect(code).toBe(0);
    expect(code).toBe(2);
    expect(text).toContain("--definitely-not-a-flag");
  });

  test.each(commands.map((c) => [c.name] as const))(
    "%s documents each flag it reads",
    async (name) => {
      const command = commands.find((c) => c.name === name);
      const { text } = await run([name, "--help"]);
      const documented = `${command?.usage}\n${command?.moreFlags?.join(" ") ?? ""}\n${text}`;
      const missing = [...flagsRead(sources.get(name) ?? [])].filter(
        (f) => f !== "--help" && !documented.includes(f) && !NOT_OWN[name]?.includes(f),
      );
      expect(missing).toEqual([]);
    },
  );
});
