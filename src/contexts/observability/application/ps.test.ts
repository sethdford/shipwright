import { describe, expect, test } from "bun:test";
import type { PsPane } from "../domain/ps";
import type { PsStore } from "../ports";
import { runPs } from "./ps";

function fakeStore(panes: readonly PsPane[]): PsStore {
  return {
    listPanes: async () => panes,
    now: () => new Date("2026-01-15T10:05:00.000Z"),
  };
}

describe("runPs application use case", () => {
  test("renders empty-state message when no claude windows exist", async () => {
    const res = await runPs([], fakeStore([]));
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("No Claude team windows found");
    expect(res.stdout).toContain("shipwright session");
    expect(res.stdout).toContain("No active agents.");
  });

  test("renders JSON snapshot and rejects unknown flags", async () => {
    const panes: PsPane[] = [
      {
        windowName: "claude-alpha",
        paneTitle: "builder",
        panePid: "4321",
        command: "claude",
        active: true,
        idleSeconds: 12,
        dead: false,
        paneId: "%7",
      },
    ];
    const jsonRes = await runPs(["--json"], fakeStore(panes));
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as {
      summary: { running: number; total: number };
      groups: Array<{ windowName: string }>;
    };
    expect(parsed.summary.running).toBe(1);
    expect(parsed.summary.total).toBe(1);
    expect(parsed.groups[0]?.windowName).toBe("claude-alpha");

    const bad = await runPs(["--invalid"], fakeStore([]));
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain("Unknown option");
  });
});
