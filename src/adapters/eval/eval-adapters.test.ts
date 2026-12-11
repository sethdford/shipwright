import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { FsHoldoutCorpusStore } from "./fs-holdout-corpus";
import { parseClaudeCiUsage, SqliteCiCostStore } from "./sqlite-ci-cost-store";

const SHA = "d".repeat(40);

describe("FsHoldoutCorpusStore", () => {
  test("loads and validates a pinned holdout manifest and rejects SHA drift", async () => {
    const env = createTestEnv();
    try {
      const path = join(env.root, "holdout.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          repo: "sethdford/shipwright-holdout",
          commitSha: SHA,
          cases: [
            {
              id: "h01",
              issue: 42,
              problem: "Fix edge case",
              baseSha: SHA,
              tier: "small",
              split: "holdout",
              scenarios: [{ id: "s1", description: "passes", mode: "executable" }],
              oracleCommands: [["bun", "test"]],
            },
          ],
        }),
      );
      const store = new FsHoldoutCorpusStore(path);
      const loaded = await store.load(SHA);
      expect(loaded.ok && loaded.value.cases[0]?.id).toBe("h01");
      const mismatch = await store.load("e".repeat(40));
      expect(mismatch.ok).toBe(false);
      // Read-only contract (W2-23): no write method exposed.
      expect("save" in store).toBe(false);
      expect("write" in store).toBe(false);
    } finally {
      env.cleanup();
    }
  });
});

describe("SqliteCiCostStore & parseClaudeCiUsage", () => {
  test("parses stream-json and single-json Claude usage and fails closed on garbage", () => {
    const stream = [
      JSON.stringify({ type: "assistant", message: { content: [] } }),
      JSON.stringify({
        type: "result",
        total_cost_usd: 0.42,
        duration_ms: 1500,
        usage: {
          input_tokens: 1000,
          output_tokens: 250,
          cache_read_input_tokens: 500,
          cache_creation_input_tokens: 100,
        },
      }),
    ].join("\n");
    const parsed = parseClaudeCiUsage(stream, "inv-1");
    expect(parsed.ok && parsed.value).toMatchObject({
      invocationId: "inv-1",
      costUsd: 0.42,
      inputTokens: 1000,
      outputTokens: 250,
      cacheReadTokens: 500,
      cacheCreationTokens: 100,
      durationMs: 1500,
    });
    expect(parseClaudeCiUsage("not json at all", "inv-2").ok).toBe(false);
  });

  test("reports readable: false when missing, persists entries, and fails on corrupt line", async () => {
    const env = createTestEnv();
    try {
      const path = join(env.stateDir, "ci-costs.sqlite");
      const store = new SqliteCiCostStore(path);
      const missing = await store.readAll();
      expect(missing.ok && missing.value).toEqual({ entries: [], readable: false });

      const appended = await store.append({
        invocationId: "inv-1",
        runId: "run-1",
        atMs: 1_700_000_000_000,
        status: "reserved",
        costUsd: 2.5,
      });
      expect(appended.ok).toBe(true);

      const read = await store.readAll();
      expect(read.ok && read.value.readable).toBe(true);
      expect(read.ok && read.value.entries).toHaveLength(1);

      writeFileSync(path, "not a sqlite database\n");
      const bad = await store.readAll();
      expect(bad.ok).toBe(false);
    } finally {
      env.cleanup();
    }
  });
});
