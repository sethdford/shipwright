import { expect, test } from "bun:test";
import type { Tried } from "./measure";
import { renderPage } from "./page";
import { piecesOf, without } from "./pieces";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -2 +2,2 @@ function a() {
-  return 1;
+  log();
+  return 2;
@@ -5,0 +7 @@
+// only a comment
@@ -8 +9,0 @@
-  forget();
diff --git a/src/a.test.ts b/src/a.test.ts
--- a/src/a.test.ts
+++ b/src/a.test.ts
@@ -1 +1 @@
-old();
+test();
`;

test("the pieces are the hunks that do something, without tests", () => {
  const pieces = piecesOf(DIFF);
  expect(pieces.map((p) => [p.file, p.line, p.count])).toEqual([
    ["src/a.ts", 2, 2],
    ["src/a.ts", 9, 0],
  ]);
});

test("without a piece the old lines are back in their place", () => {
  const [changed, deleted] = piecesOf(DIFF);
  if (!changed || !deleted) throw new Error("two pieces expected");
  expect(without("a\n  log();\n  return 2;\nb", changed)).toBe("a\n  return 1;\nb");
  const nine = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10";
  expect(without(nine, deleted)).toBe("1\n2\n3\n4\n5\n6\n7\n8\n9\n  forget();\n10");
});

test("the page counts who notices, and what a merge rule would have held", () => {
  const piece = (pull: number, types: boolean, tests: boolean, wrongLine: boolean): Tried => ({
    ...{ pull, piece: "src/a.ts:1", types, tests, wrongLine },
  });
  const big = [1, 2, 3].map(() => piece(1, false, false, false));
  const tried = [...big, piece(2, true, false, true), piece(2, false, true, false)];
  const page = renderPage({ measured: "2027-01-01", left: [], tried });
  expect(page).toContain("| At least one of them | 2 of 5 | 40.0%");
  expect(page).toContain("without the biggest change (3 pieces) | 2 of 2 |");
  expect(page).toContain("In 1 of the 2 changes there is a piece that nobody would miss.");
  expect(page).toContain("would have held 1 of these 2 changes");
});
