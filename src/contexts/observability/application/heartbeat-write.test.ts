import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runHeartbeat } from "./heartbeat";

const NOW = Date.parse("2026-12-22T10:01:00Z");
const FILE = "/home/.shipwright/heartbeats/job.json";

async function write(options: readonly string[], files: Record<string, string> = {}) {
  const fake = fakeWorkspace({ files });
  const code = await runHeartbeat(["write", "job", ...options], fake.ws, fake.io, NOW);
  return { code, text: fake.output() + fake.errors(), files: fake.files };
}

async function expectRefused(options: readonly string[], named: readonly string[]) {
  const result = await write(options);
  expect({ options, refused: result.code !== 0 }).toEqual({ options, refused: true });
  for (const part of named) expect(result.text).toContain(part);
  expect({ options, written: [...result.files.keys()] }).toEqual({ options, written: [] });
}

async function saved(options: readonly string[]) {
  const result = await write(options);
  const raw = result.files.get(FILE);
  return {
    code: result.code,
    beat: raw === undefined ? null : (JSON.parse(raw) as Record<string, unknown>),
  };
}

const BAD_VALUES = ["abc", "-1", "1.5", "12abc"];

describe("heartbeat write numbers", () => {
  test("AC-1: refuses an --issue that is no whole number and names option and value", async () => {
    for (const value of BAD_VALUES) {
      await expectRefused(["--issue", value], ["--issue", value]);
    }
  });

  test("AC-2: refuses an --iteration that is no whole number and names option and value", async () => {
    for (const value of BAD_VALUES) {
      await expectRefused(["--iteration", value], ["--iteration", value]);
    }
  });

  test("AC-3: refuses a --pid that is no whole number and names option and value", async () => {
    for (const value of BAD_VALUES) {
      await expectRefused(["--pid", value], ["--pid", value]);
    }
  });

  test("AC-4: refuses an empty, blank or missing --issue", async () => {
    await expectRefused(["--issue", ""], ["--issue"]);
    await expectRefused(["--issue", " "], ["--issue"]);
    await expectRefused(["--issue"], ["--issue"]);
  });

  test("AC-4: refuses an empty, blank or missing --iteration", async () => {
    await expectRefused(["--iteration", ""], ["--iteration"]);
    await expectRefused(["--iteration", " "], ["--iteration"]);
    await expectRefused(["--iteration"], ["--iteration"]);
  });

  test("AC-4: refuses an empty, blank or missing --pid", async () => {
    await expectRefused(["--pid", ""], ["--pid"]);
    await expectRefused(["--pid", " "], ["--pid"]);
    await expectRefused(["--pid"], ["--pid"]);
  });

  test("AC-5: saves valid numbers including 0, and defaults without the options", async () => {
    expect(await saved(["--issue", "0", "--iteration", "0", "--pid", "0"])).toMatchObject({
      code: 0,
      beat: { issue: 0, iteration: 0, pid: 0 },
    });
    expect(await saved(["--issue", "42", "--iteration", "7", "--pid", "123"])).toMatchObject({
      code: 0,
      beat: { issue: 42, iteration: 7, pid: 123 },
    });
    expect(await saved(["--stage", "build", "--activity", "compiling"])).toMatchObject({
      code: 0,
      beat: {
        issue: null,
        iteration: null,
        pid: 0,
        stage: "build",
        last_activity: "compiling",
      },
    });
  });

  test("AC-6: a refused write leaves the existing heartbeat unchanged", async () => {
    const before = '{"issue":5,"updated_at":"2026-12-22T10:00:00Z"}\n';
    for (const options of [
      ["--issue", ""],
      ["--stage", "test", "--iteration", ""],
      ["--issue", "9", "--pid", ""],
    ]) {
      const result = await write(options, { [FILE]: before });
      expect({ options, refused: result.code !== 0 }).toEqual({ options, refused: true });
      expect(result.files.get(FILE)).toBe(before);
    }
  });
});
