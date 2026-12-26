import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../../adapters/process/bun-process-runner";
import { ProcessFuzzPort } from "../../adapters/quality/process-fuzz-port";
import { type FuzzDeps, runFuzzCommand } from "../../contexts/quality";
import { createTestEnv, type TestEnv } from "../../testing/test-env";

let env: TestEnv;
let repo: string;
const PATH = "/usr/local/bin:/usr/bin:/bin";
const git = (...args: string[]) => {
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const run = Bun.spawnSync(["git", ...id, ...args], { cwd: repo });
  if (run.exitCode !== 0) throw new Error(`git ${args[0]}: ${run.stderr}`);
};
const write = (text: string) => writeFileSync(join(repo, "src", "parse.ts"), text);

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "src", "size.ts"), "export const size = (s: string) => s.length;\n");
  write('import { size } from "./size";\nexport const parse = (s: string) => size(s);\n');
  git("add", ".");
  git("commit", "-q", "-m", "first");
});
afterEach(() => env.cleanup());

async function fuzz(...args: string[]) {
  const [out, wrong]: [string[], string[]] = [[], []];
  const files = new Map<string, string>();
  const deps: FuzzDeps = {
    port: new ProcessFuzzPort(new BunProcessRunner(), { PATH, SECRET: "s3cret" }, () => repo),
    store: {
      home: "/home",
      readText: async (p) => files.get(p) ?? null,
      writeText: async (p, c) => void files.set(p, c),
    },
  };
  const io = { out: (t: string) => void out.push(t), err: (t: string) => void wrong.push(t) };
  const code = await runFuzzCommand(args, io, () => deps);
  return { code, out: out.join(""), wrong: wrong.join(""), kept: [...files.values()].join() };
}
const PARSE = ["run", "src/parse.ts", "parse"];

test("a function that holds is said to hold", async () => {
  const run = await fuzz(...PARSE, "--iterations", "100");
  expect(run).toMatchObject({ code: 0, out: "✓ parse: nothing found with 100 inputs (seed 42)\n" });
  expect(run.kept).toContain('"fuzzRuns": 1');
});

test("a crash comes with its shortest input and a test for it", async () => {
  write('export const parse = async (s: string) => (s === "admin" ? s.missing.x : s);\n');
  const { code, out } = await fuzz(...PARSE);
  expect(code).toBe(2);
  expect(out).toContain('It crashes on "admin"');
  expect(out).toContain('await parse("admin");');
});

test("a new version is compared with the one of a commit, with the files it imported then", async () => {
  writeFileSync(
    join(repo, "src", "size.ts"),
    "export const size = (s: string) => [...s].length;\n",
  );
  expect((await fuzz(...PARSE)).code).toBe(0);
  const { code, out } = await fuzz(...PARSE, "--against", "main", "--json");
  expect(code).toBe(2);
  const [finding] = JSON.parse(out).findings;
  expect(finding).toMatchObject({ kind: "divergence", error: "before: 2, now: 1" });
  git("commit", "-q", "-a", "-m", "second");
  expect((await fuzz(...PARSE, "--against", "main")).code).toBe(0);
});

test("a function that never answers is stopped, and the input is named", async () => {
  write('export const parse = (s: string) => { while (s === "loop") {} };\n');
  const { code, out } = await fuzz(...PARSE, "--timeout", "2");
  expect(code).toBe(2);
  expect(out).toContain("It never answers");
  expect(out).toContain("loop");
});

test("the function sees no secret and prints nothing into the report", async () => {
  write('export const parse = () => { console.log("noise"); if (process.env.SECRET) null.x; };\n');
  expect(await fuzz(...PARSE)).toMatchObject({ code: 0, wrong: "" });
});

test("what cannot run is refused with the reason", async () => {
  const why = async (...args: string[]) => {
    const { code, wrong } = await fuzz(...args);
    expect(code).toBe(1);
    return wrong;
  };
  expect(await why("run")).toContain("Name a file and the function");
  expect(await why("run", "src/none.ts", "parse")).toContain("There is no file src/none.ts");
  expect(await why("run", "src/parse.ts", "none")).toContain('exports no function "none"');
  expect(await why(...PARSE, "--against", "nowhere")).toContain('no commit "nowhere"');
  expect(await why(...PARSE, "--against", "--output=x")).toContain("no commit");
  expect(await why(...PARSE, "--kind", "date")).toContain("--kind must be one of");
  expect(await why(...PARSE, "--iterations", "0")).toContain(
    '--iterations must be a whole number from 1 to 1000000, not "0"',
  );
  expect(await why(...PARSE, "--seed")).toContain("--seed needs a value");
  expect(await why("fly")).toContain("Unknown fuzz subcommand: fly");
  write("export const parse = () => process.exit(0);\n");
  expect(await why(...PARSE)).toContain("ended the whole process");
});

test("the self-test finds its planted bug, and corpus prints inputs", async () => {
  expect((await fuzz("self-test")).out).toContain('It crashes on "%"');
  expect((await fuzz("corpus", "--iterations", "3")).out.trim().split("\n")).toHaveLength(3);
  expect(JSON.parse((await fuzz("corpus", "--json")).out).count).toBe(80);
  expect((await fuzz("help")).out).toContain("shipwright fuzz run <file> <function>");
});
