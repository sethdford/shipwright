import { expect, test } from "bun:test";
import { notByThisChange, PASSES_ALONE, testFileOf } from "./test-file-of";

const TRACKED = [
  "engine/src/test/java/com/x/PoolTest.java",
  "a/src/test/java/com/x/SameTest.java",
  "b/src/test/java/com/x/SameTest.java",
  "app/src/test/kotlin/com/x/KTest.kt",
  "tests/test_a.py",
  "src/a.test.ts",
  "packages/x/src/deep/b.test.ts",
];

test.each([
  ["com.x.PoolTest.runsOnPool", "engine/src/test/java/com/x/PoolTest.java"],
  ["com.x.PoolTest$Nested.runs", "engine/src/test/java/com/x/PoolTest.java"],
  ["com.x.KTest.runs", "app/src/test/kotlin/com/x/KTest.kt"],
  ["tests/test_a.py::test_x[a - b]", "tests/test_a.py"],
  ["src/a.test.ts > sum > adds", "src/a.test.ts"],
  ["src/deep/b.test.ts > adds", "packages/x/src/deep/b.test.ts"],
  // Two files, an unknown one, a task of a monorepo, and runners that name no file.
  ["com.x.SameTest.runs", null],
  ["com.x.GoneTest.runs", null],
  ["src/a.test.ts > adds [x:test]", null],
  ["x/a > TestA", null],
  ["a::adds", null],
  ["adds", null],
])("%s is in %s", (name, file) => {
  expect(testFileOf(name, TRACKED)).toBe(file);
});

test("the words for old failures say when one only failed in the suite", () => {
  expect(notByThisChange(["a"])).toBe("already failed on the base branch");
  expect(notByThisChange(["a", `b ${PASSES_ALONE}`])).toContain("passed by itself");
});
