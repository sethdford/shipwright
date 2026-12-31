import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { buildCliAgent } from "./build-cli-agent";
import { transcriptFolder, transcriptKeeper } from "./transcripts";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

const TOKEN = "a-token-that-looks-like-nothing";
const STREAM = `{"type":"assistant","message":{"content":"my token is ${TOKEN}"}}\n{"type":"result","subtype":"success","result":"done"}\n`;
const task = {
  ...{ prompt: "p", cwd: "/", model: "sonnet", effort: "low" as const, allowedTools: [] },
  ...{ maxTurns: 1, maxBudgetUsd: 1, timeoutMs: 1000 },
};

test("nothing is kept until somebody asks, and a wrong value is refused", () => {
  for (const off of [undefined, "", "0", "off", "false"])
    expect(transcriptKeeper({ HOME: "/h", SHIPWRIGHT_TRANSCRIPTS: off })).toBeUndefined();
  expect(transcriptFolder({ HOME: "/h", SHIPWRIGHT_TRANSCRIPTS: "on" })).toBe(
    "/h/.shipwright/transcripts",
  );
  expect(transcriptFolder({ SHIPWRIGHT_TRANSCRIPTS: "/logs/t" })).toBe("/logs/t");
  expect(() => transcriptFolder({ HOME: "/h", SHIPWRIGHT_TRANSCRIPTS: "logs" })).toThrow("logs");
});

test("each call of a run's agent leaves one private file without the machine's secrets", async () => {
  env = createTestEnv();
  const { home } = env;
  const runner: ProcessRunner = {
    run: async () => ({ exitCode: 0, stdout: STREAM, stderr: "", timedOut: false }),
  };
  const on = { HOME: home, SHIPWRIGHT_TRANSCRIPTS: "on", ANTHROPIC_API_KEY: TOKEN };
  const agent = buildCliAgent(on, runner);
  await agent.runTask(task);
  await agent.runTask(task);
  const folder = join(home, ".shipwright", "transcripts");
  const files = readdirSync(folder).map((f) => join(folder, f));
  expect(files).toHaveLength(2);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  for (const f of files) {
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readFileSync(f, "utf8")).toContain("my token is [redacted]");
  }
});

test("a folder that cannot be made is a warning, never the end of a run", () => {
  env = createTestEnv();
  const file = join(env.home, "file");
  writeFileSync(file, "");
  const said: string[] = [];
  transcriptKeeper({ SHIPWRIGHT_TRANSCRIPTS: join(file, "x") }, (l) => said.push(l))?.(STREAM);
  expect(said.join()).toContain("was not kept");
});
