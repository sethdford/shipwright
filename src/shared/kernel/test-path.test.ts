import { expect, test } from "bun:test";
import { isTestPath, mayBeTestFile } from "./test-path";

const TESTS = [
  "src/x.test.ts",
  "lib/a.spec.mjs",
  "pkg/test_parse.py",
  "pkg/parse_test.go",
  "lib/parse_spec.rb",
  "lib/parse_test.exs",
  "app/ParseTest.java",
  "App/ParseTests.cs",
  "scripts/sw-loop-test.sh",
  "src/parse/tests.rs",
  "src/openapi_tests.rs",
];

test.each(TESTS)("%s is a test by its name", (path) => {
  expect(isTestPath(path)).toBe(true);
  expect(mayBeTestFile(path)).toBe(true);
});

test.each(["tests/data.json", "src/__tests__/a.tsx", "test/unit/foo.rb", "spec/helper.rb"])(
  "%s is a test because of its folder",
  (path) => {
    expect(isTestPath(path)).toBe(true);
  },
);

test.each(["src/parse.ts", "testing.md", "src/contest.ts", "latest/x.go", "src/spec-diff.ts"])(
  "%s is not a test",
  (path) => {
    expect(isTestPath(path)).toBe(false);
    expect(mayBeTestFile(path)).toBe(false);
  },
);

test("only the guards count a test-like name in an unknown language", () => {
  for (const path of ["lib/parse_test.lua", "bin/run_test.sh", "lib/a.test.lua"]) {
    expect(isTestPath(path)).toBe(false);
    expect(mayBeTestFile(path)).toBe(true);
  }
});

test("a specification in a data file is not a test", () => {
  expect(mayBeTestFile("api/openapi.spec.yaml")).toBe(false);
});
