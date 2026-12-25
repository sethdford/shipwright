import { expect, test } from "bun:test";
import { fakeWorkspace } from "../../testing/fake-workspace";
import { eventLogPath, recordEvent } from "./event-log";

test("adds an event after the ones that are there", async () => {
  const { ws, files } = fakeWorkspace({
    files: { "/home/.shipwright/events.jsonl": '{"type":"a"}\n' },
  });
  await recordEvent(ws, "b", { issue: 7 });
  const rows = (files.get("/home/.shipwright/events.jsonl") ?? "").trim().split("\n");
  expect(rows.map((row) => JSON.parse(row))).toEqual([
    { type: "a" },
    { type: "b", issue: 7, ts: expect.any(String), ts_epoch: expect.any(Number) },
  ]);
});

test("EVENTS_FILE moves the log", () => {
  expect(eventLogPath({ home: "/h", env: { EVENTS_FILE: "/tmp/e.jsonl" } })).toBe("/tmp/e.jsonl");
  expect(eventLogPath({ home: "/h", env: { EVENTS_FILE: " " } })).toBe(
    "/h/.shipwright/events.jsonl",
  );
});

test("a log that can't be written stops no command", async () => {
  const appendText = () => Promise.reject(new Error("disk full"));
  await recordEvent({ home: "/h", env: {}, appendText }, "b");
});
