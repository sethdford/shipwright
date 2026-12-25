import { expect, test } from "bun:test";
import { ROOT } from "./rule-catalog";

// The test runner makes scripts executable. One that is committed without the bit then shows up as a
// changed shell script in every pull request of the pipeline, and shell scripts wait for a person.
test("every script directly under scripts/ is committed as executable", () => {
  const listed = Bun.spawnSync(["git", "ls-files", "-s", "--", "scripts/*.sh"], { cwd: ROOT });
  const rows = listed.stdout.toString().trim().split("\n");
  const top = rows.filter((r) => /\tscripts\/[^/]+$/.test(r));
  expect(top.length).toBeGreaterThan(30);
  expect(top.filter((r) => !r.startsWith("100755"))).toEqual([]);
});
