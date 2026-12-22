/**
 * Two checks that the proofs say something about the code (ADR-0046). Needs `lean` on PATH.
 *   1. The TypeScript functions and their Lean translation give the same answers on a grid of inputs.
 *   2. Every small wrong change to a function breaks at least one theorem.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { leanModule, VERIFIED_CORE_PATH } from "../../src/contexts/quality/domain/core-emit";
import { coreMutants } from "../../src/contexts/quality/domain/core-mutants";
import {
  type CoreFunction,
  type CoreType,
  parseVerifiedCore,
} from "../../src/contexts/quality/domain/core-parser";
import * as core from "../../src/shared/kernel/verified-core";

const ROOT = resolve(import.meta.dir, "../..");
const THEOREMS = join(ROOT, "lean/ShipwrightKernel/CoreTheorems.lean");
const PARALLEL = 4;
const functions = parseVerifiedCore(readFileSync(join(ROOT, VERIFIED_CORE_PATH), "utf8"));
const scratch = mkdtempSync(join(tmpdir(), "sw-core-proofs-"));

async function lean(args: readonly string[], dir: string) {
  const proc = Bun.spawn(["lean", ...args], {
    cwd: dir,
    env: { ...process.env, LEAN_PATH: dir },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { ok: (await proc.exited) === 0, output: `${stdout}${stderr}` };
}

/** Compiles one version of the core and returns the folder that holds it. */
async function buildCore(name: string, fns: readonly CoreFunction[]): Promise<string> {
  const dir = join(scratch, name);
  mkdirSync(join(dir, "ShipwrightKernel"), { recursive: true });
  const src = join(dir, "Core.lean");
  writeFileSync(src, leanModule(fns));
  const built = await lean(["-o", join(dir, "ShipwrightKernel/Core.olean"), src], dir);
  copyFileSync(THEOREMS, join(dir, "CoreTheorems.lean"));
  if (!built.ok) throw new Error(`${name} does not compile, so it tests nothing:\n${built.output}`);
  return dir;
}

type Value = number | boolean;

/** Every combination while that is feasible, otherwise a fixed pseudo-random sample. */
function inputs(params: readonly CoreType[]): readonly (readonly Value[])[] {
  const values = params.map((t): readonly Value[] =>
    t === "boolean" ? [false, true] : [-1, 0, 1, 2, 6, 7, 150, 151],
  );
  const total = values.reduce((n, v) => n * v.length, 1);
  const count = Math.min(total, 4096);
  let seed = 12345;
  const pick = (i: number) => {
    if (total <= count) return i;
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * total);
  };
  return Array.from({ length: count }, (_, i) => {
    let n = pick(i);
    return values.map((v) => {
      const value = v[n % v.length] as Value;
      n = Math.floor(n / v.length);
      return value;
    });
  });
}

/** Lean reads the inputs from a string, because it cannot elaborate array literals this long. */
function leanEval(fn: CoreFunction, rows: readonly (readonly Value[])[]): string {
  const data = rows.map((r) => r.map(Number).join(" ")).join(",");
  const args = fn.params.map((p, i) =>
    p.type === "number" ? `(v.getD ${i} 0)` : `(v.getD ${i} 0 != 0)`,
  );
  const parse = `let v : List Int := (row.splitOn " ").map String.toInt!`;
  const call = `toString (${fn.name} ${args.join(" ")})`;
  return `#eval IO.println (String.intercalate "," (("${data}".splitOn ",").map fun row => ${parse}; ${call}))`;
}

async function checkTranslation(dir: string): Promise<number> {
  const table = core as unknown as Record<string, (...args: readonly Value[]) => Value>;
  const cases = functions.map((fn) => ({ fn, rows: inputs(fn.params.map((p) => p.type)) }));
  const lines = cases.map(({ fn, rows }) => leanEval(fn, rows));
  const header = ["import ShipwrightKernel.Core", "open ShipwrightKernel.Core"];
  writeFileSync(join(dir, "Compare.lean"), [...header, ...lines].join("\n"));
  const actual = (await lean(["Compare.lean"], dir)).output.trim().split("\n");
  cases.forEach(({ fn, rows }, i) => {
    const expected = rows.map((r) => String(table[fn.name]?.(...r))).join(",");
    if (actual[i] !== expected) {
      const found = (actual[i] ?? "nothing").slice(0, 400);
      throw new Error(`${fn.name}: Lean and TypeScript disagree\n${found}`);
    }
  });
  return cases.reduce((n, c) => n + c.rows.length, 0);
}

async function survivingMutants(): Promise<{ total: number; survivors: readonly string[] }> {
  const queue = coreMutants(functions).map((m, i) => ({ ...m, name: `mutant${i}` }));
  const total = queue.length;
  const survivors: string[] = [];
  const worker = async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const dir = await buildCore(m.name, m.functions);
      if ((await lean(["CoreTheorems.lean"], dir)).ok) survivors.push(m.label);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { total, survivors };
}

try {
  const dir = await buildCore("original", functions);
  const proved = await lean(["CoreTheorems.lean"], dir);
  if (!proved.ok)
    throw new Error(`the theorems do not hold for the current code:\n${proved.output}`);
  const cases = await checkTranslation(dir);
  console.log(`translation ok: Lean and TypeScript agree on ${cases} inputs`);
  const { total, survivors } = await survivingMutants();
  if (survivors.length > 0) {
    throw new Error(
      `${survivors.length} of ${total} wrong versions still pass every theorem:\n${survivors.join("\n")}`,
    );
  }
  console.log(`proofs ok: all ${total} wrong versions of the code break a theorem`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
