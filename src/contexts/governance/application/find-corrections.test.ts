import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { parseDoc } from "../domain/doc";
import type { Correction } from "../domain/mine-corrections";
import { addedLines, brokenRules, renderRule } from "../domain/repo-rule";
import { findCorrections } from "./find-corrections";

const SAID: Correction = {
  ...{ path: "src/jobs/run.ts", url: "https://github.com/o/r/pull/7#discussion_r1" },
  ...{ before: 'console.log("started");', after: 'logger.info("started");' },
  said: "Our logs go through the logger.",
};
const BASE: Readonly<Record<string, string>> = {
  "src/a.ts": "logger.info(1);",
  "src/b.ts": "logger.info(2);\nmyconsole.log(3);",
  "tools/x.ts": "console.log(4);",
};

const find = async (corrections: readonly Correction[], files = BASE) => {
  const found = await findCorrections(
    {
      reviews: { corrections: async () => ok(corrections) },
      docs: { list: async () => ok([]), read: async (_, path) => ok(files[path] ?? "") },
      history: {
        changes: async () => ok([]),
        filesWith: async (_, expression) =>
          ok(Object.keys(files).filter((f) => new RegExp(expression, "i").test(files[f] ?? ""))),
      },
    },
    { root: "." },
  );
  return found.ok ? found.value : expect.unreachable();
};
const why = async (c: Partial<Correction>, files = BASE) =>
  (await find([{ ...SAID, ...c }], files)).refused.map((r) => r.why);

test("a name that a person replaced is refused in the next change, and the message names the better one", async () => {
  const { rules } = await find([SAID, { ...SAID, url: "https://github.com/o/r/pull/9", said: "" }]);
  expect(rules).toHaveLength(1);
  const rule = rules[0] ?? expect.unreachable();
  expect(rule).toMatchObject({ id: "rule-not-console-log", appliesTo: ["src/**/*.ts"] });
  expect(rule.evidence).toHaveLength(2);

  const merged = parseDoc("standard", ".shipwright/standards/r.md", renderRule(rule));
  const broken = (path: string, line: string) =>
    brokenRules([merged], {
      paths: [path],
      added: addedLines(`+++ b/${path}\n@@ -1 +1 @@\n+${line}`),
    });
  expect(broken("src/new.ts", "  console.log(x);")).toEqual([
    "rule-not-console-log (.shipwright/standards/r.md): src/new.ts uses console.log. " +
      'Use `logger.info` instead of `console.log`, as in `logger.info("started");`.',
  ]);
  expect(broken("src/new.ts", "  logger.info(x);")).toEqual([]);
  expect(broken("tools/new.ts", "  console.log(x);")).toEqual([]);
});

test("no rule where the base still does it the old way, or hardly knows the better one", async () => {
  expect(await why({}, { ...BASE, "src/c.ts": "console.log(5);" })).toEqual([
    "1 files still use it, for example src/c.ts",
  ]);
  expect(await why({ before: "const total = 1;", after: "const amount = 1;" })).toEqual([
    "only 0 files use amount, so it may be a name for one thing",
  ]);
});

test.each([
  ["a rewrite", { after: "logger.info(JSON.stringify(started));" }],
  ["a sign", { after: 'console.log("started")' }],
  ["a short name", { before: "x1 = 1", after: "logger.info = 1" }],
])("%s says nothing that a program could look for", async (_, c) => {
  expect(await find([{ ...SAID, ...c }])).toEqual({ rules: [], refused: [] });
});
