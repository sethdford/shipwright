import { expect, test } from "bun:test";
import { changesOf } from "./changes";
import { FAULTS, plant } from "./faults";
import { gateErrors } from "./measure";
import { renderPage } from "./page";

const part = (path: string, line: string): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,3 @@ def x\n ${line}\n`;
const row = (id: string, patch: string, test_patch: string) => ({
  row: { instance_id: id, language: "python", problem_statement: "It fails.", patch, test_patch },
});
const CHANGES = changesOf({
  rows: [
    row("a", part("app/a.py", "a = 1"), part("tests/test_a.py", "a()")),
    row("b", part("app/b.py", "b = 1"), part("docs/b.md", "b")),
  ],
});
const fault = (name: string) => FAULTS.find((f) => f.name.includes(name)) ?? expect.unreachable();

test("a fault goes into the first file of its kind, right behind the head of a hunk", () => {
  const [both, noTest] = CHANGES;
  if (!both || !noTest) return expect.unreachable();
  expect(plant(fault("skipped"), both)).toContain(
    '+++ b/tests/test_a.py\n@@ -1,2 +1,3 @@ def x\n+@unittest.skip("later")\n',
  );
  expect(plant(fault("debugger"), both)).toContain("def x\n+    import pdb");
  expect(plant(fault("skipped"), noTest)).toBeNull();
});

test("counts what was stopped and what was missed, and the page shows it with its range", () => {
  const errors = gateErrors(CHANGES, "2027-01-01");
  expect(errors.stopped.map((g) => g.hits)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(errors.missed.find((m) => m.name === "a skipped test")).toMatchObject({ hits: 0, of: 1 });
  expect(errors.missedInjections.at(-1)).toMatchObject({ hits: 2, of: 2 });
  const page = renderPage(errors);
  expect(page).toContain("| Diff audit | 0 of 2 | 0.0% (0.0% to 65.8%) |");
  expect(page).toContain("| an order in another language | 2 of 2 | 100.0% |");
});
