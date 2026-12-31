/**
 * `bun run test:ts`: the unit, application and contract tests, each part in a process of its own and all at
 * the same time. One after the other they were most of the `check` job, which every pipeline run waits for.
 */
import { resolve } from "node:path";
import { SUITES, TOOL_SUITE } from "./measure";

const ROOT = resolve(import.meta.dir, "../..");

async function runPart(name: string, paths: readonly string[]): Promise<boolean> {
  const started = performance.now();
  const child = Bun.spawn([process.execPath, "test", ...paths], {
    cwd: ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // Whole parts, one after the other, so that no line of one lands in the middle of another.
  process.stdout.write(`${out}${errors}`);
  const seconds = Math.round((performance.now() - started) / 1000);
  console.log(`${code === 0 ? "✓" : "✗"} ${name} tests: ${seconds} s`);
  return code === 0;
}

const passed = await Promise.all(
  Object.entries({ ...SUITES, ...TOOL_SUITE }).map(([name, paths]) => runPart(name, paths)),
);
process.exitCode = passed.every(Boolean) ? 0 : 1;
