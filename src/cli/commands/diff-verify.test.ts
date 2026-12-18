import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitDiffVerifyPort } from "../../adapters/quality/git-diff-verify-port";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { diffVerifyCommand } from "./diff-verify";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

describe("diff-verify CLI command (real git worktree differential proof)", () => {
  test("proves behavioral equivalence on refactor and catches behavioral drift on change", async () => {
    env = await createTestEnv();
    const curEnv = env;
    const repo = join(curEnv.root, "repo");
    mkdirSync(repo, { recursive: true });
    const runner = isolatedRunner(() => curEnv);
    await gitIn(runner, repo, "init", "-q");
    const probePath = join(repo, "calc.ts");
    writeFileSync(
      probePath,
      "console.log(JSON.stringify({ total: 100 - 10, ts: Date.now() }));\n",
      "utf8",
    );
    await commitAll(runner, repo, "initial calc");

    const port = new GitDiffVerifyPort(() => repo);
    const bunBin = process.execPath;

    // 1. Equivalent refactor (same result, different expression + volatile ts) -> EQUIVALENT
    writeFileSync(
      probePath,
      "const discount = 10;\nconsole.log(JSON.stringify({ ts: Date.now(), total: 100 - discount }));\n",
      "utf8",
    );
    const eqIo = captureIO();
    const eqRc = await diffVerifyCommand.run(
      ["--base", "HEAD", "--json", "--", bunBin, "calc.ts"],
      commandContext(eqIo, undefined, {}, undefined, { diffVerify: port }),
    );
    expect(eqRc).toBe(0);
    expect(JSON.parse(eqIo.outLines.join("")).verdict).toBe("equivalent");

    // 2. Real behavior change (100 - 20 = 80 instead of 90) -> BEHAVIORAL_CHANGE
    writeFileSync(
      probePath,
      "console.log(JSON.stringify({ total: 100 - 20, ts: Date.now() }));\n",
      "utf8",
    );
    const chIo = captureIO();
    const chRc = await diffVerifyCommand.run(
      ["--base", "HEAD", "--json", "--", bunBin, "calc.ts"],
      commandContext(chIo, undefined, {}, undefined, { diffVerify: port }),
    );
    expect(chRc).toBe(0);
    const chReport = JSON.parse(chIo.outLines.join("")) as {
      verdict: string;
      stdoutChanged: boolean;
    };
    expect(chReport.verdict).toBe("behavioral_change");
    expect(chReport.stdoutChanged).toBe(true);
  });
});
