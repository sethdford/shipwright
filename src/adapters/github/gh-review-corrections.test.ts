import { expect, test } from "bun:test";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { GhReviewCorrections } from "./gh-review-corrections";

const ROW = {
  body: "Use the logger.\r\n```suggestion\r\n  logger.info(1);\r\n```\r\n",
  ...{ path: "src/a.ts", url: "https://github.com/o/r/pull/7#discussion_r1" },
  hunk: "@@ -1,2 +1,3 @@\n const a = 1;\n-old(1);\n+console.log(1);",
  ...{ type: "User", association: "MEMBER", from: null, to: 2 },
};
const read = async (stdout: string, exitCode = 0) => {
  const runner = new FakeProcessRunner([
    { prefix: ["gh", "api", "-X", "GET"], result: { exitCode, stdout, stderr: "boom" } },
  ]);
  return { found: await new GhReviewCorrections(runner).corrections("/repo"), runner };
};
const rows = async (...given: readonly object[]) => {
  const { found } = await read(given.map((g) => JSON.stringify(g)).join("\n"));
  return found.ok ? found.value : expect.unreachable();
};

test("a suggested change is a correction of the line it stands under", async () => {
  expect(await rows(ROW)).toEqual([
    {
      ...{ path: "src/a.ts", url: ROW.url, said: "Use the logger." },
      ...{ before: "console.log(1);", after: "logger.info(1);" },
    },
  ]);
  const [both] = await rows({ ...ROW, from: 1, to: 2 });
  expect(both?.before).toBe("const a = 1;\nconsole.log(1);");
});

test("strangers, bots and comments without a suggestion make no rule", async () => {
  const others = [{ association: "NONE" }, { type: "Bot" }, { body: "Use the logger." }];
  expect(await rows(...others.map((o) => ({ ...ROW, ...o })))).toEqual([]);
});

test("asks in the repository's folder, and an answer that failed is an error", async () => {
  const { runner, found } = await read("", 1);
  expect(found.ok).toBe(false);
  expect(runner.calls[0]?.cwd).toBe("/repo");
});
