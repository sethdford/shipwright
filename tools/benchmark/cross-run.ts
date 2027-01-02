/**
 * Runs in a task's container: every change's tests against every other change, and against the code as it
 * was. No model is asked and no hidden test is known here (see cross.ts).
 *
 *   bun cross-run.js <folder with *.patch> <result.json>
 */
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { isTestFile, isTestPath } from "../../src/shared/kernel/test-path";
import { type Cell, commandsFor, readRun } from "./cross-command";

const BASE = "base";
const RUN_MS = 12 * 60_000;
/** Harbor ends a try after 100 minutes, and then nothing is kept. */
const ALL_MS = 85 * 60_000;

interface Suite {
  /** Whole files of tests and what they read. */
  readonly files: ReadonlyMap<string, Buffer>;
  /** Rust keeps unit tests at the end of the file that they test. */
  readonly tails: ReadonlyMap<string, string>;
}

const RUST_TESTS = /^#\[cfg\(test\)\]\s*\n(?:#\[[^\n]*\]\s*\n)*(?:pub(?:\([^)]*\))? )?mod \w+ \{/m;

/** `text` with the unit tests of another version of the same file; null when one of them has none. */
export function withTail(text: string, tail: string): string | null {
  const at = RUST_TESTS.exec(text)?.index;
  return at === undefined ? null : text.slice(0, at) + tail;
}

export function tailOf(text: string): string | null {
  const at = RUST_TESTS.exec(text)?.index;
  return at === undefined ? null : text.slice(at);
}

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

const root = (): string => git("rev-parse", "--show-toplevel").trim();

class Checkout {
  private readonly added = new Set<string>();
  constructor(
    private readonly base: string,
    private readonly patches: string,
  ) {}

  /** The code as it was, or with one change on it. Only files that we added are deleted. */
  put(id: string): boolean {
    for (const path of this.added) rmSync(path, { force: true, recursive: true });
    this.added.clear();
    git("reset", "-q", "--hard", this.base);
    if (id === BASE) return true;
    try {
      git("apply", "--whitespace=nowarn", "--index", join(this.patches, `${id}.patch`));
    } catch {
      return false;
    }
    return true;
  }

  suite(): Suite {
    const files = new Map<string, Buffer>();
    const tails = new Map<string, string>();
    const changed = git("diff", "--name-only", "--diff-filter=d", "-z", this.base).split("\0");
    for (const path of changed.filter(Boolean)) {
      if (!statSync(path).isFile()) continue;
      if (isTestPath(path)) files.set(path, readFileSync(path));
      else if (path.endsWith(".rs")) {
        const tail = tailOf(readFileSync(path, "utf8"));
        if (tail) tails.set(path, tail);
      }
    }
    return { files, tails };
  }

  lay(suite: Suite): void {
    for (const [path, content] of suite.files) {
      if (!existsSync(path)) this.added.add(path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    for (const [path, tail] of suite.tails) {
      const text = existsSync(path) ? withTail(readFileSync(path, "utf8"), tail) : null;
      if (text !== null) writeFileSync(path, text);
    }
  }
}

function run(argv: readonly string[], cwd: string): Promise<Cell> {
  return new Promise((done) => {
    const [program = "", ...args] = argv;
    const env = {
      ...process.env,
      CI: "1",
      INSTA_UPDATE: "no",
      GOTOOLCHAIN: "auto",
      PYTHONDONTWRITEBYTECODE: "1",
    };
    const child = spawn(program, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-400_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid ?? 0), "SIGKILL");
      } catch {}
    }, RUN_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ is: "none", why: String(e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done(readRun({ exitCode: code ?? 1, timedOut, output }));
    });
  });
}

async function main(patches: string, out: string): Promise<void> {
  process.chdir(root());
  const until = Date.now() + ALL_MS;
  const ids = readdirSync(patches)
    .filter((f) => f.endsWith(".patch"))
    .map((f) => f.slice(0, -".patch".length))
    .sort();
  const checkout = new Checkout(git("rev-parse", "HEAD").trim(), patches);
  const cells: Record<string, Record<string, Cell[]>> = {};
  const commands: Record<string, string[]> = {};
  const save = () => writeFileSync(out, JSON.stringify({ commands, cells }));
  const suites = new Map<string, { suite: Suite; runs: ReturnType<typeof commandsFor> }>();

  const ask = async (code: string, tests: string) => {
    const held = suites.get(tests);
    if (!held || !checkout.put(code)) return;
    checkout.lay(held.suite);
    const row: Cell[] = [];
    for (const r of held.runs) {
      row.push(Date.now() > until ? { is: "none", why: "no time" } : await run(r.argv, r.cwd));
    }
    cells[code] = { ...cells[code], [tests]: row };
    save();
  };

  for (const id of ids) {
    if (!checkout.put(id)) {
      commands[id] = ["the change does not apply"];
      continue;
    }
    const suite = checkout.suite();
    const tests = [...[...suite.files.keys()].filter(isTestFile), ...suite.tails.keys()];
    const runs = commandsFor(tests);
    commands[id] = runs.map((r) => `${relative(process.cwd(), r.cwd) || "."}$ ${r.argv.join(" ")}`);
    suites.set(id, { suite, runs });
    await ask(id, id);
  }
  // A suite that its own change fails says nothing about another one.
  const sound = ids.filter((id) => cells[id]?.[id]?.some((c) => c.is === "pass"));
  for (const tests of sound) for (const code of ids) if (code !== tests) await ask(code, tests);
  for (const tests of sound) await ask(BASE, tests);
  checkout.put(BASE);
  save();
}

if (import.meta.main) {
  const [patches = "", out = ""] = process.argv.slice(2);
  await main(patches, out);
}
