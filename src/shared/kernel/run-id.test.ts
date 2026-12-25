import { expect, test } from "bun:test";
import { newRunId } from "./run-id";

test("two runs that start in the same millisecond get ids of their own", () => {
  const ids = new Set(Array.from({ length: 200 }, () => newRunId("pipeline", 1_798_217_152_518)));
  expect(ids.size).toBe(200);
  for (const id of ids) expect(id).toMatch(/^pipeline-1798217152518-[0-9a-f]{8}$/);
});
