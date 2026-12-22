import { describe, expect, test } from "bun:test";
import type { CiWorkflowPort } from "../../contexts/integrations";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { ciCommand } from "./ci";

function makeMockCiPort(): { port: CiWorkflowPort; files: Map<string, string>; events: string[] } {
  const files = new Map<string, string>([
    [
      ".claude/pipeline-artifacts/composed-pipeline.json",
      JSON.stringify({ name: "composed", stages: [{ id: "build", enabled: true }] }),
    ],
    [
      ".github/workflows/test.yml",
      "name: Test\non:\n  push:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Run\n        run: bun test\n",
    ],
  ]);
  const events: string[] = [];
  const port: CiWorkflowPort = {
    readFile: async (p) =>
      files.has(p) ? ok(files.get(p) ?? "") : err({ kind: "not_found", message: p }),
    writeFile: async (p, content) => {
      files.set(p, content);
      return ok(undefined);
    },
    readTemplate: async (rel) => ok(`# template ${rel}\n      - uses: actions/cache@v4\n`),
    listWorkflowContents: async () => [...files.values()],
    getRemoteUrl: async () => "git@github.com:testorg/testrepo.git",
    recordEvent: async (type) => {
      events.push(type);
    },
  };
  return { port, files, events };
}

describe("ci CLI command", () => {
  test("supports help, version, generate, matrix, cache, analyze, secrets, badges, validate, runners, and unknown errors", async () => {
    const { port, files, events } = makeMockCiPort();
    const run = async (args: string[]) => {
      const io = captureIO();
      const code = await ciCommand.run(
        args,
        commandContext(io, undefined, {}, undefined, { ci: port }),
      );
      return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
    };

    expect((await run(["help"])).out).toContain("shipwright ci");
    expect((await run(["version"])).out).toContain("shipwright ci v");
    expect((await run(["generate"])).code).toBe(0);
    expect(files.has(".github/workflows/shipwright-generated.yml")).toBe(true);
    expect((await run(["matrix", "out/matrix.yml"])).code).toBe(0);
    expect((await run(["cache"])).code).toBe(0);
    expect((await run(["analyze"])).out).toContain("Workflow Analysis");
    expect((await run(["validate"])).code).toBe(0);
    expect((await run(["secrets", "audit"])).code).toBe(0);
    expect((await run(["badges", "test"])).out).toContain("testorg/testrepo");
    expect((await run(["runners", "list"])).out).toContain("ubuntu-latest");
    expect((await run(["runners", "recommend"])).out).toContain("recommendations");
    expect((await run(["bogus"])).code).toBe(1);
    expect(events).toContain("ci_workflow_generated");
  });
});
