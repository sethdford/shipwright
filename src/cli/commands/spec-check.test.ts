import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeFileReader } from "../../adapters/state/node-file-reader";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { specCheckCommand } from "./spec-check";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

describe("spec-check CLI command", () => {
  test("approves crisp specs from disk and blocks contradictory specs with exit 1", async () => {
    env = await createTestEnv();
    const specFile = join(env.root, "issue.md");
    writeFileSync(
      specFile,
      [
        "Target module: `src/contexts/planning/domain/spec-verify.ts`.",
        "- [ ] Must return exit 0 for valid specs.",
        "- [ ] Invalid or missing input must reject with exit 1.",
      ].join("\n"),
      "utf8",
    );

    const okIo = captureIO();
    const okRc = await specCheckCommand.run(
      ["--file", specFile, "--json"],
      commandContext(okIo, undefined, {}, new NodeFileReader()),
    );
    expect(okRc).toBe(0);
    expect(JSON.parse(okIo.outLines.join("")).verdict).toBe("ready");

    const badIo = captureIO();
    const badRc = await specCheckCommand.run(
      [
        "--text",
        "Must be read-only in src/api.ts, and must write rows with timeout 5s and timeout 30s.",
        "--json",
      ],
      commandContext(badIo, undefined, {}, new NodeFileReader()),
    );
    expect(badRc).toBe(1);
    expect(JSON.parse(badIo.outLines.join("")).verdict).toBe("contradictory");
  });
});
