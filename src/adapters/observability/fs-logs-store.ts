import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  LogFileInfo,
  LogsStore,
  LogTeamSummary,
  TmuxPaneInfo,
} from "../../contexts/observability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";

function listLogFiles(dir: string): readonly LogFileInfo[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: LogFileInfo[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
    const full = join(dir, entry.name);
    try {
      files.push({ name: entry.name, path: full, mtimeMs: statSync(full).mtimeMs });
    } catch {
      // File disappeared during scan.
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Filesystem + tmux adapter for `shipwright logs`. */
export class FsLogsStore implements LogsStore {
  readonly logsDir: string;

  constructor(
    private readonly runner: ProcessRunner,
    homeDir: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.logsDir = join(homeDir, ".shipwright", "logs");
  }

  async logsDirExists(): Promise<boolean> {
    return isDirectory(this.logsDir);
  }

  async listTeamDirs(): Promise<readonly LogTeamSummary[]> {
    if (!isDirectory(this.logsDir)) return [];
    const names = readdirSync(this.logsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort(byCodeUnit);
    return names.map((name) => ({ name, files: listLogFiles(join(this.logsDir, name)) }));
  }

  async findTeamDir(
    team: string,
  ): Promise<{ readonly name: string; readonly files: readonly LogFileInfo[] } | null> {
    const exact = join(this.logsDir, team);
    if (isDirectory(exact)) return { name: team, files: listLogFiles(exact) };
    const prefixed = `claude-${team}`;
    const prefixedPath = join(this.logsDir, prefixed);
    if (isDirectory(prefixedPath)) return { name: prefixed, files: listLogFiles(prefixedPath) };
    return null;
  }

  async readFile(path: string): Promise<string> {
    return readFileSync(path, "utf8");
  }

  async writeCapturedLog(teamDirName: string, fileName: string, content: string): Promise<void> {
    const dir = join(this.logsDir, teamDirName);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, fileName), content, "utf8");
  }

  async listTmuxPanes(): Promise<readonly TmuxPaneInfo[]> {
    try {
      const res = await this.runner.run({
        argv: [
          "tmux",
          "list-panes",
          "-a",
          "-F",
          "#{session_name}:#{window_index}|#{window_name}|#{pane_id}|#{pane_title}",
        ],
      });
      if (res.exitCode !== 0) return [];
      return res.stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
          const [sessionWindow = "", windowName = "", paneId = "", paneTitle = ""] =
            line.split("|");
          return { sessionWindow, windowName, paneId, paneTitle };
        });
    } catch {
      return [];
    }
  }

  async captureTmuxPane(paneId: string): Promise<string | null> {
    try {
      const res = await this.runner.run({
        argv: ["tmux", "capture-pane", "-t", paneId, "-pS", "-"],
      });
      return res.exitCode === 0 ? res.stdout : null;
    } catch {
      return null;
    }
  }

  async followFile(path: string): Promise<void> {
    const proc = Bun.spawn(["tail", "-f", path], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    await proc.exited;
  }

  now(): Date {
    return this.clock();
  }
}
