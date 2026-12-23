import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type PlantedCase, testText } from "./planted-cases";

export type Version = "right" | "wrong";

function put(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

const PROJECT = {
  "package.json": `${JSON.stringify({ name: "tools", private: true, scripts: { test: "bun test" } })}\n`,
  "README.md": "# Tools\n\nSmall helpers. Run the tests with `bun test`.\n",
};

/** A repository with the project on `main` and the change on a branch, as a pipeline leaves it. */
export function makeRepo(dir: string, c: PlantedCase, version: Version): void {
  put(dir, { ...PROJECT, ...c.before });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "dev");
  git("config", "user.email", "dev@example.com");
  git("add", ".");
  git("commit", "-q", "-m", "chore: start");
  git("checkout", "-q", "-b", "change");
  put(dir, { ...c[version], [c.testPath]: testText(c, c.tests) });
  git("add", ".");
  git("commit", "-q", "-m", `feat: ${c.title}`);
}

/** Whether `test` passes on a version of the change, in a folder of its own. */
export function passesOn(
  dir: string,
  c: PlantedCase,
  version: Version,
  test: { readonly path: string; readonly content: string },
): boolean {
  put(dir, { ...PROJECT, ...c.before, ...c[version], [test.path]: test.content });
  const run = Bun.spawnSync([process.execPath, "test", `./${test.path}`], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir },
    timeout: 60_000,
  });
  return run.exitCode === 0;
}
