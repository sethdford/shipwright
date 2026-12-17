import { describe, expect, test } from "bun:test";
import { TMUX_PS_FORMAT } from "../../contexts/observability";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { TmuxPsStore } from "./tmux-ps-store";

describe("TmuxPsStore", () => {
  test("lists panes from tmux via argv array and returns empty array on tmux failure", async () => {
    const runner = new FakeProcessRunner([
      {
        prefix: ["tmux", "list-panes", "-a", "-F", TMUX_PS_FORMAT],
        result: {
          exitCode: 0,
          stdout: "claude-team|leader|12345|claude|1|30|0|%1\n",
          stderr: "",
        },
      },
    ]);
    const store = new TmuxPsStore(runner, () => new Date("2026-01-15T10:05:00Z"));
    const panes = await store.listPanes();
    expect(panes.length).toBe(1);
    expect(panes[0]?.windowName).toBe("claude-team");
    expect(panes[0]?.paneId).toBe("%1");

    const failing = new FakeProcessRunner([
      {
        prefix: ["tmux", "list-panes"],
        result: { exitCode: 1, stdout: "", stderr: "no server running" },
      },
    ]);
    const emptyStore = new TmuxPsStore(failing);
    expect(await emptyStore.listPanes()).toEqual([]);
  });
});
