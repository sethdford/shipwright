import { describe, expect, test } from "bun:test";
import {
  formatElapsed,
  formatIsoUtcSeconds,
  parseStatusArgs,
  parseWorktreePipelineMeta,
} from "./status";
import { renderStatusHuman } from "./status-render";

describe("status domain", () => {
  test("parseStatusArgs handles --json, --help, default, and unknown flags", () => {
    expect(parseStatusArgs([])).toEqual({ ok: true, mode: "human" });
    expect(parseStatusArgs(["--json"])).toEqual({ ok: true, mode: "json" });
    expect(parseStatusArgs(["--help"])).toEqual({ ok: true, mode: "help" });
    expect(parseStatusArgs(["-h"])).toEqual({ ok: true, mode: "help" });
    expect(parseStatusArgs(["--nope"])).toEqual({ ok: false, error: "Unknown option: --nope" });
  });

  test("formatIsoUtcSeconds omits milliseconds and formatElapsed scales units", () => {
    expect(formatIsoUtcSeconds(new Date("2026-02-12T10:01:02.789Z"))).toBe("2026-02-12T10:01:02Z");
    expect(formatElapsed(45)).toBe("45s");
    expect(formatElapsed(125)).toBe("2m 5s");
    expect(formatElapsed(3720)).toBe("1h 2m");
  });

  test("parseWorktreePipelineMeta extracts frontmatter fields", () => {
    const md = [
      "current_stage: build",
      'current_stage_description: "Running tests"',
      'stage_progress: "intake:complete build:running"',
      'goal: "Fix auth"',
    ].join("\n");
    expect(parseWorktreePipelineMeta(md)).toEqual({
      currentStage: "build",
      stageDescription: "Running tests",
      stageProgress: "intake:complete build:running",
      goal: "Fix auth",
    });
  });

  test("renderStatusHuman includes all standard headers", () => {
    const output = renderStatusHuman({
      now: new Date("2026-02-12T10:01:00Z"),
      tmuxWindows: [
        { session_window: "main:1", name: "claude-alpha", panes: 3, active: true, claude: true },
      ],
      teams: [{ name: "alpha", members: 3, has_config: true, memberNames: ["lead", "builder"] }],
      taskLists: [{ team: "alpha", total: 4, completed: 2, in_progress: 1, pending: 1 }],
      daemon: {
        running: false,
        pid: null,
        started_at: "2026-02-12T08:00:00Z",
        last_poll: "2026-02-12T10:01:00Z",
        active_jobs: [{ issue: 42, title: "Streaming" }],
        queued: [35],
        recent_completions: [
          { issue: 4, result: "success", duration: "5m" },
          { issue: 5, result: "waiting", duration: "5m" },
        ],
      },
      worktreeMeta: new Map(),
      events: [],
      tracker: { provider: "linear", url: null },
      heartbeats: [{ job_id: "pipeline-42", stage: "build", timestamp: null, iteration: 2 }],
      machines: [{ name: "localhost", host: "127.0.0.1" }],
      database: null,
      developers: { status: null, dashboardUrl: "http://localhost:8767", curlAvailable: false },
    });
    expect(output).toContain("TMUX WINDOWS");
    expect(output).toContain("TEAM CONFIGS");
    expect(output).toContain("TASK LISTS");
    expect(output).toContain("DAEMON PIPELINES");
    expect(output).toContain("ISSUE TRACKER");
    expect(output).toContain("AGENT HEARTBEATS");
    expect(output).toContain("REMOTE MACHINES");
    expect(output).toContain("✓ #4  success");
    expect(output).toContain("⏸ #5  waiting");
  });
});
