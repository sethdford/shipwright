import {
  countLines,
  formatCaptureTimestamp,
  formatLogTime,
  grepContent,
  isClaudeWindow,
  type LogsRequest,
  sanitizeLogName,
} from "../domain/logs";
import type { LogFileInfo, LogsStore } from "../ports";

export interface LogsOutput {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly exitCode: number;
}

async function captureLogs(store: LogsStore): Promise<string[]> {
  const panes = await store.listTmuxPanes();
  const ts = formatCaptureTimestamp(store.now());
  let captured = 0;
  for (const pane of panes) {
    if (!pane.windowName || !isClaudeWindow(pane.windowName)) continue;
    const content = await store.captureTmuxPane(pane.paneId);
    if (content === null) continue;
    const safeWindow = sanitizeLogName(pane.windowName);
    const safeTitle = sanitizeLogName(pane.paneTitle || `pane-${pane.paneId}`);
    await store.writeCapturedLog(safeWindow, `${safeTitle}-${ts}.log`, content);
    captured++;
  }
  return captured > 0
    ? [`✓ Captured ${captured} pane(s) to ${store.logsDir}/`]
    : ["⚠ No Claude team panes found to capture"];
}

async function listLogs(store: LogsStore): Promise<LogsOutput> {
  const stdout = ["", "  Agent Logs", "  ══════════════════════════════════════════", ""];
  if (!(await store.logsDirExists())) {
    stdout.push("  No logs directory yet.", "  Capture logs with: shipwright logs --capture", "");
    return { stdout, stderr: [], exitCode: 0 };
  }
  const teams = await store.listTeamDirs();
  if (teams.length === 0) {
    stdout.push(
      "  No log directories found.",
      "  Capture logs with: shipwright logs --capture",
      "",
    );
    return { stdout, stderr: [], exitCode: 0 };
  }
  for (const team of teams) {
    stdout.push(`  ● ${team.name}  ${team.files.length} logs`);
    const latest = team.files[0];
    if (latest) stdout.push(`    └─ latest: ${formatLogTime(latest.mtimeMs)}`);
  }
  stdout.push("");
  return { stdout, stderr: [], exitCode: 0 };
}

async function grepLogs(
  store: LogsStore,
  files: readonly LogFileInfo[],
  pattern: string,
): Promise<string[]> {
  const stdout = [`▸ Searching for '${pattern}' in ${files.length} log file(s)...`, ""];
  let found = false;
  for (const file of files) {
    const matches = grepContent(await store.readFile(file.path), pattern);
    if (matches.length === 0) continue;
    found = true;
    stdout.push(`  ── ${file.name}`);
    for (const m of matches) stdout.push(`    ${m.lineNumber}:${m.line}`);
    stdout.push("");
  }
  if (!found) stdout.push(`⚠ No matches for '${pattern}'`);
  return stdout;
}

async function showLatestLogs(store: LogsStore, files: readonly LogFileInfo[]): Promise<string[]> {
  const stdout = [`▸ ${files.length} log file(s):`];
  const contents = await Promise.all(files.map((f) => store.readFile(f.path)));
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;
    stdout.push(`  • ${file.name}  (${countLines(contents[i] ?? "")} lines)`);
  }
  const latest = files[0];
  if (latest) {
    stdout.push(
      "",
      `▸ Most recent: ${latest.name}`,
      "  ──────────────────────────────────────────",
    );
    const latestText = (contents[0] ?? "").replace(/\n$/, "");
    if (latestText.length > 0) stdout.push(latestText);
  }
  return stdout;
}

async function showTeamLogs(store: LogsStore, request: LogsRequest): Promise<LogsOutput> {
  const team = request.team ?? "";
  const stdout: string[] = [];
  let found = await store.findTeamDir(team);
  if (!found) {
    stdout.push(`▸ No saved logs for '${team}'. Capturing live scrollback...`);
    stdout.push(...(await captureLogs(store)));
    found = await store.findTeamDir(team);
    if (!found) {
      return { stdout, stderr: [`✗ No team panes matching '${team}' found`], exitCode: 1 };
    }
  }
  stdout.push("", `  Logs — ${found.name}`, "  ══════════════════════════════════════════", "");
  const paneFilter = request.pane?.toLowerCase() ?? null;
  const files = paneFilter
    ? found.files.filter((f) => f.name.toLowerCase().includes(paneFilter))
    : found.files;
  if (files.length === 0) {
    const msg = request.pane
      ? `⚠ No logs matching pane '${request.pane}' in ${found.name}`
      : `⚠ No log files in ${found.name}`;
    stdout.push(msg);
    return { stdout, stderr: [], exitCode: 0 };
  }
  if (request.follow) {
    const latest = files[0];
    if (latest) {
      stdout.push(`▸ Tailing: ${latest.name}`, "  (Ctrl+C to stop)", "");
      await store.followFile(latest.path);
    }
    return { stdout, stderr: [], exitCode: 0 };
  }
  const body = request.grep
    ? await grepLogs(store, files, request.grep)
    : await showLatestLogs(store, files);
  stdout.push(...body);
  return { stdout, stderr: [], exitCode: 0 };
}

export async function runLogs(store: LogsStore, request: LogsRequest): Promise<LogsOutput> {
  if (request.capture) {
    return { stdout: await captureLogs(store), stderr: [], exitCode: 0 };
  }
  if (!request.team) return listLogs(store);
  return showTeamLogs(store, request);
}
