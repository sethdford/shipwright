import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { relocateVenv } from "./relocate-venv";

let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

const PATH = "/usr/local/bin:/usr/bin:/bin";
const run = (...argv: string[]) => new BunProcessRunner().run({ argv, env: { PATH } });

test("a copied virtual environment runs its own Python and the code of its own checkout", async () => {
  const built = join(env.root, "built");
  const own = join(env.root, "own");
  for (const dir of [built, own]) mkdirSync(dir);
  expect((await run("python3", "-m", "venv", "--without-pip", join(built, ".venv"))).exitCode).toBe(
    0,
  );
  writeFileSync(join(built, "app.py"), "where = 'built'\n");
  writeFileSync(join(own, "app.py"), "where = 'own'\n");
  const site = "import site; print(site.getsitepackages()[0])";
  const packages = (await run(join(built, ".venv/bin/python"), "-c", site)).stdout.trim();
  writeFileSync(join(packages, "app.pth"), `${built}\n${built}-2/src\n`);
  const tool = `#!${built}/.venv/bin/python\nimport app; print(app.where)\n`;
  writeFileSync(join(built, ".venv/bin/tool"), tool, { mode: 0o755 });
  renameSync(join(built, ".venv"), join(own, ".venv"));

  await relocateVenv(join(own, ".venv"));
  expect((await run(join(own, ".venv/bin/tool"))).stdout.trim()).toBe("own");
  const pth = readFileSync(packages.replace(built, own).concat("/app.pth"), "utf8");
  // A folder whose name only begins the same way is another one.
  expect(pth).toBe(`${own}\n${built}-2/src\n`);
});

test("a folder that is no virtual environment stays as it is", async () => {
  await relocateVenv(join(env.root, "none"));
});
