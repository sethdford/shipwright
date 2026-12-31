import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findRules, loadGuidance, renderRule } from "../../contexts/governance";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { foundRules } from "../delivery/found-rules";
import { NodeFileReader } from "../state/node-file-reader";
import { GitRepoDocs } from "./git-repo-docs";
import { GitRepoHistory } from "./git-repo-history";

let env: TestEnv;
let root: string;
const runner = isolatedRunner(() => env);
const docs = () => new GitRepoDocs(runner, new NodeFileReader());

async function commit(files: Readonly<Record<string, string>>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  await commitAll(runner, root, "c");
}

beforeEach(async () => {
  env = createTestEnv();
  root = join(env.root, "repo");
  mkdirSync(root);
  await gitIn(runner, root, "init", "-q", "-b", "main");
});
afterEach(() => env.cleanup());

const PYPROJECT = [
  'requires-python = ">=3.9"',
  "[tool.ruff.lint.flake8-tidy-imports.banned-api]",
  '"six".msg = "Python 3 only"',
  '"attr".msg = "Use attrs"',
  "",
].join("\n");

test("rules are found with their evidence, and what the code contradicts is refused", async () => {
  await commit({ "pyproject.toml": PYPROJECT, "src/old.py": "import attr\n" });
  for (let i = 0; i < 12; i++) {
    await commit({ "src/a.py": `x = ${i}\n`, [`changelog.d/${i}.md`]: "note\n" });
  }
  const found = await findRules(docs(), new GitRepoHistory(runner), { root, ref: "HEAD" });
  if (!found.ok) throw new Error(found.error.message);
  expect(found.value.rules.map((r) => r.id)).toEqual([
    "rule-change-notes",
    "rule-oldest-python",
    "rule-no-six",
  ]);
  expect(found.value.refused).toEqual([{ title: "Nothing imports attr", why: "src/old.py does" }]);

  // Merged by a person, they hold; a branch that breaks two of them is told so.
  const files = found.value.rules.map((r) => [`.shipwright/standards/${r.id}.md`, renderRule(r)]);
  await commit(Object.fromEntries(files));
  await gitIn(runner, root, "checkout", "-q", "-b", "work");
  await commit({ "src/a.py": "import six\n" });
  const broken = await foundRules({}, runner)?.(root, "main");
  expect(broken?.map((b) => b.split(" ")[0])).toEqual(["rule-change-notes", "rule-no-six"]);
  expect(foundRules({ SHIPWRIGHT_GOVERNANCE: "off" }, runner)).toBeUndefined();

  // Only the rules whose evidence is gone are held back.
  await gitIn(runner, root, "checkout", "-q", "main");
  rmSync(join(root, "changelog.d"), { recursive: true });
  await commit({ "pyproject.toml": PYPROJECT.replace("3.9", "3.10") });
  const now = await loadGuidance(docs(), { root, ref: "main" });
  expect(now.ok && now.value.docs.map((d) => `${d.id} ${d.status}`)).toEqual([
    "rule-change-notes stale",
    "rule-no-six accepted",
    "rule-oldest-python stale",
  ]);
});

test("a search that fails is an error, not an empty answer", async () => {
  await commit({ "a.txt": "x" });
  const history = new GitRepoHistory(runner);
  expect(await history.filesWith({ root }, "nothing")).toEqual({ ok: true, value: [] });
  expect((await history.filesWith({ root }, "(")).ok).toBe(false);
  expect((await history.filesWith({ root, ref: "--all" }, "x")).ok).toBe(false);
  expect((await history.changes({ root, ref: "gone" }, 5)).ok).toBe(false);
});
