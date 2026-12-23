import { describe, expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { NO_USAGE_LIMIT } from "../domain/usage-limit";
import { DAEMON_EVENTS_STREAM } from "./daemon-journal";
import {
  checkUsageLimit,
  enterUsageLimit,
  restoreUsageLimit,
  USAGE_LIMIT_RESUMED_EVENT,
  usageLimitViewOf,
} from "./daemon-usage-limit";

const HOUR = 3600 * 1000;
const hit = { snippet: "5-hour limit reached", resetAtMs: null };

async function journalTypes(ports: ReturnType<typeof createFakeDaemonPorts>["ports"]) {
  const rows = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  return rows.ok ? rows.value.map((r) => r.type) : [];
}

describe("usage-limit pause across a daemon restart", () => {
  test("a restarted daemon keeps a pause that still runs", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    const paused = await enterUsageLimit(ports, DEFAULT_DAEMON_CONFIG, NO_USAGE_LIMIT, hit);
    const restored = await restoreUsageLimit(ports);
    expect(restored).toEqual(paused);
    controls.nowMs += 2 * HOUR;
    expect((await checkUsageLimit(ports, restored)).phase).toBe("running");
    expect((await journalTypes(ports)).at(-1)).toBe(USAGE_LIMIT_RESUMED_EVENT);
  });

  test("restarting a daemon that stopped on the limit lets it work again", async () => {
    const { ports } = createFakeDaemonPorts();
    const config = { ...DEFAULT_DAEMON_CONFIG, usageLimitMaxResumes: 0 };
    const stopped = await enterUsageLimit(ports, config, NO_USAGE_LIMIT, hit);
    expect(stopped.phase).toBe("stopped_usage_limit");
    expect(await restoreUsageLimit(ports)).toEqual(NO_USAGE_LIMIT);
    const rows = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
    expect(usageLimitViewOf(rows.ok ? rows.value : [])).toBeNull();
  });

  test("a daemon that never hit the limit starts clear", async () => {
    const { ports } = createFakeDaemonPorts();
    expect(await restoreUsageLimit(ports)).toEqual(NO_USAGE_LIMIT);
    expect(await journalTypes(ports)).toEqual([]);
  });
});
