import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { FileProgressMarkerWriter } from "./progress-marker";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("FileProgressMarkerWriter (W2-06)", () => {
  test("stamps run-scoped ISO time on progressing and preserves it across plateau/stalled", async () => {
    env = createTestEnv();
    const lastFile = join(env.stateDir, "progress.last");
    const markerFile = join(env.stateDir, "progress.marker");
    const writer = new FileProgressMarkerWriter(lastFile, markerFile, "55001");

    await writer.record("plateau", "2026-12-20T10:00:00Z");
    expect(readFileSync(markerFile, "utf8").trim()).toBe(
      "<!-- SHIPWRIGHT-PROGRESS: 55001 none verdict=plateau -->",
    );

    await writer.record("progressing", "2026-12-20T10:15:00Z");
    expect(readFileSync(markerFile, "utf8").trim()).toBe(
      "<!-- SHIPWRIGHT-PROGRESS: 55001 2026-12-20T10:15:00Z verdict=progressing -->",
    );

    await writer.record("stalled", "2026-12-20T11:45:00Z");
    expect(readFileSync(markerFile, "utf8").trim()).toBe(
      "<!-- SHIPWRIGHT-PROGRESS: 55001 2026-12-20T10:15:00Z verdict=stalled -->",
    );
  });
});
