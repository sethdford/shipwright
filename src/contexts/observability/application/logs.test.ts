import { describe, expect, test } from "bun:test";
import type { LogsStore, TmuxPaneInfo } from "../ports";
import { runLogs } from "./logs";

function fakeLogsStore(
  teams: Record<string, Record<string, { content: string; mtimeMs: number }>>,
  panes: readonly TmuxPaneInfo[] = [],
  dirExists = true,
): LogsStore {
  const store = { ...teams };
  return {
    logsDir: "/home/.shipwright/logs",
    logsDirExists: async () => dirExists,
    listTeamDirs: async () =>
      Object.entries(store)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, files]) => ({
          name,
          files: Object.entries(files)
            .map(([fn, meta]) => ({ name: fn, path: `${name}/${fn}`, mtimeMs: meta.mtimeMs }))
            .sort((a, b) => b.mtimeMs - a.mtimeMs),
        })),
    findTeamDir: async (team) => {
      const key = store[team] ? team : store[`claude-${team}`] ? `claude-${team}` : null;
      if (!key) return null;
      const files = store[key] ?? {};
      return {
        name: key,
        files: Object.entries(files)
          .map(([fn, meta]) => ({ name: fn, path: `${key}/${fn}`, mtimeMs: meta.mtimeMs }))
          .sort((a, b) => b.mtimeMs - a.mtimeMs),
      };
    },
    readFile: async (path) => {
      const [team, file] = path.split("/");
      return store[team ?? ""]?.[file ?? ""]?.content ?? "";
    },
    writeCapturedLog: async (team, file, content) => {
      store[team] ??= {};
      store[team][file] = { content, mtimeMs: 1_700_000_000_000 };
    },
    listTmuxPanes: async () => panes,
    captureTmuxPane: async () => "captured scrollback\n",
    followFile: async () => {},
    now: () => new Date("2026-02-15T12:00:00Z"),
  };
}

describe("runLogs", () => {
  test("lists teams and reports missing logs directory", async () => {
    const empty = await runLogs(fakeLogsStore({}, [], false), {
      team: null,
      pane: null,
      grep: null,
      follow: false,
      capture: false,
    });
    expect(empty.stdout.join("\n")).toContain("No logs directory yet.");

    const listed = await runLogs(
      fakeLogsStore({ "claude-alpha": { "builder.log": { content: "hi\n", mtimeMs: 1000 } } }),
      { team: null, pane: null, grep: null, follow: false, capture: false },
    );
    expect(listed.stdout.join("\n")).toContain("claude-alpha");
    expect(listed.stdout.join("\n")).toContain("1 logs");
  });

  test("shows team logs, pane filter, and grep search", async () => {
    const store = fakeLogsStore({
      "claude-myteam": {
        "builder-1.log": { content: "INFO: start\nERROR: boom\n", mtimeMs: 2000 },
        "reviewer-1.log": { content: "WARN: review\n", mtimeMs: 1000 },
      },
    });
    const show = await runLogs(store, {
      team: "myteam",
      pane: null,
      grep: null,
      follow: false,
      capture: false,
    });
    expect(show.exitCode).toBe(0);
    expect(show.stdout.join("\n")).toContain("claude-myteam");
    expect(show.stdout.join("\n")).toContain("builder-1.log");

    const grepHit = await runLogs(store, {
      team: "claude-myteam",
      pane: null,
      grep: "ERROR",
      follow: false,
      capture: false,
    });
    expect(grepHit.stdout.join("\n")).toContain("2:ERROR: boom");

    const paneMiss = await runLogs(store, {
      team: "claude-myteam",
      pane: "missing",
      grep: null,
      follow: false,
      capture: false,
    });
    expect(paneMiss.stdout.join("\n")).toContain("No logs matching pane");
  });

  test("capture writes claude panes and misses return exit 1 for unknown team", async () => {
    const store = fakeLogsStore({}, [
      { sessionWindow: "s:1", windowName: "claude-dev", paneId: "%1", paneTitle: "builder" },
      { sessionWindow: "s:2", windowName: "vim", paneId: "%2", paneTitle: "editor" },
    ]);
    const cap = await runLogs(store, {
      team: null,
      pane: null,
      grep: null,
      follow: false,
      capture: true,
    });
    expect(cap.stdout.join("\n")).toContain("Captured 1 pane(s)");

    const missing = await runLogs(fakeLogsStore({}), {
      team: "nobody",
      pane: null,
      grep: null,
      follow: false,
      capture: false,
    });
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.join("\n")).toContain("No team panes matching");
  });
});
