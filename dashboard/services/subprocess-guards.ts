// Allowlisted subprocess operations for the dashboard server (git worktree
// inspection, gh issue/PR reads, ssh to registered machines, local daemon
// control). Every call uses execFileSync or spawn with an argv array — never a
// shell string — and validates all inputs at the boundary (#8534, F12).
import { execFileSync, spawn, type ExecFileSyncOptions } from "child_process";
import {
  isValidShipwrightPath,
  isValidSshHost,
  isValidSshUser,
  isValidWorkerCount,
  sshArgv,
} from "./machine-validators";

export {
  isSignalablePid,
  isValidShipwrightPath,
  isValidSshHost,
  isValidSshUser,
  isValidWorkerCount,
  SHIPWRIGHT_PATH_RE,
  signalPid,
  SSH_HOST_RE,
  SSH_USER_RE,
  sshArgv,
  validateMachineFields,
} from "./machine-validators";

export type ArgvRunner = (
  file: string,
  args: string[],
  options: ExecFileSyncOptions,
) => string;

const PIPE_STDIO: ExecFileSyncOptions["stdio"] = ["pipe", "pipe", "pipe"];
const UTF8_OPTS: ExecFileSyncOptions = {
  encoding: "utf-8",
  timeout: 10000,
  stdio: PIPE_STDIO,
};

const runArgv: ArgvRunner = (file, args, options) => {
  const out = execFileSync(file, args, options);
  return out == null ? "" : String(out);
};

export function discoverGitRepoRoot(run: ArgvRunner = runArgv): string | null {
  try {
    const out = run("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf-8",
      timeout: 3000,
      stdio: PIPE_STDIO,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export interface WorktreeDiffResult {
  diff: string;
  stats: { files_changed: number; insertions: number; deletions: number };
}

export function readWorktreeDiff(
  worktreeBase: string,
  run: ArgvRunner = runArgv,
): WorktreeDiffResult {
  const stats = { files_changed: 0, insertions: 0, deletions: 0 };
  const opts: ExecFileSyncOptions = { ...UTF8_OPTS, cwd: worktreeBase };
  let diff = "";
  try {
    diff = run("git", ["diff", "HEAD", "--no-color"], opts).trim();
  } catch {
    try {
      diff = run("git", ["diff", "--no-color"], opts).trim();
    } catch {
      diff = "";
    }
  }
  try {
    const statRaw = run(
      "git",
      ["diff", "HEAD", "--stat", "--no-color"],
      opts,
    ).trim();
    const statMatch = statRaw.match(
      /(\d+) files? changed(?:, (\d+) insertions?[^,]*)?(?:, (\d+) deletions?)?/,
    );
    if (statMatch) {
      stats.files_changed = parseInt(statMatch[1], 10) || 0;
      stats.insertions = parseInt(statMatch[2], 10) || 0;
      stats.deletions = parseInt(statMatch[3], 10) || 0;
    }
  } catch {
    // ignore missing HEAD / git failure
  }
  return { diff, stats };
}

const STATUS_NAMES: Record<string, string> = {
  A: "added",
  D: "deleted",
  M: "modified",
};

export function readWorktreeChangedFiles(
  worktreeBase: string,
  run: ArgvRunner = runArgv,
): Array<{ path: string; status: string }> {
  const files: Array<{ path: string; status: string }> = [];
  try {
    const raw = run("git", ["diff", "HEAD", "--name-status", "--no-color"], {
      ...UTF8_OPTS,
      cwd: worktreeBase,
    }).trim();
    if (!raw) return files;
    for (const line of raw.split("\n")) {
      const parts = line.split("\t");
      if (parts.length < 2) continue;
      const code = parts[0].trim();
      files.push({
        path: parts.slice(1).join("\t"),
        status: STATUS_NAMES[code] ?? code,
      });
    }
  } catch {
    // ignore
  }
  return files;
}

function formatGithubIssueSummary(
  issue: Record<string, unknown>,
  prs: Array<Record<string, unknown>>,
): Record<string, unknown> {
  const pr = prs.length > 0 ? prs[0] : null;
  const checks = pr
    ? ((pr.statusCheckRollup as Array<Record<string, string>>) || []).map(
        (c) => ({
          name: c.name || c.context || "",
          status: (c.conclusion || c.state || "pending").toLowerCase(),
        }),
      )
    : [];
  return {
    configured: true,
    issue_title: issue.title || "",
    issue_state: String(issue.state || "").toLowerCase(),
    issue_url: issue.url || "",
    pr_number: pr ? (pr.number as number) : null,
    pr_state: pr ? String(pr.state || "").toLowerCase() : null,
    pr_url: pr ? (pr.url as string) || "" : null,
    checks,
  };
}

export function fetchGithubIssueSummary(
  issueNum: number,
  run: ArgvRunner = runArgv,
): Record<string, unknown> {
  if (!Number.isSafeInteger(issueNum) || issueNum <= 0)
    return { configured: false };
  try {
    const issueRaw = run(
      "gh",
      [
        "issue",
        "view",
        String(issueNum),
        "--json",
        "title,state,labels,assignees,url",
      ],
      UTF8_OPTS,
    );
    const prRaw = run(
      "gh",
      [
        "pr",
        "list",
        "--search",
        `issue-${issueNum}`,
        "--json",
        "number,state,url,statusCheckRollup,reviews",
      ],
      UTF8_OPTS,
    );
    return formatGithubIssueSummary(JSON.parse(issueRaw), JSON.parse(prRaw));
  } catch {
    return { configured: false };
  }
}

export function scaleRemoteDaemon(
  sshUser: string,
  host: string,
  swPath: string,
  maxWorkers: number,
  run: ArgvRunner = runArgv,
): void {
  if (
    !isValidSshUser(sshUser) ||
    !isValidSshHost(host) ||
    !isValidShipwrightPath(swPath) ||
    !isValidWorkerCount(maxWorkers) ||
    host === "localhost" ||
    host === "127.0.0.1"
  ) {
    return;
  }
  try {
    run("ssh", sshArgv(sshUser, host, `${swPath} daemon scale ${maxWorkers}`), {
      timeout: 10000,
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch {
    // Remote scale command failed — update saved anyway
  }
}

export function checkRemoteDaemonHealth(
  sshUser: string,
  host: string,
  swPath: string,
  run: ArgvRunner = runArgv,
): { reachable: boolean; daemonRunning: boolean } {
  if (
    !isValidSshUser(sshUser) ||
    !isValidSshHost(host) ||
    !isValidShipwrightPath(swPath)
  ) {
    return { reachable: false, daemonRunning: false };
  }
  try {
    const result = run(
      "ssh",
      sshArgv(sshUser, host, `${swPath} ps 2>/dev/null || echo OFFLINE`, [
        "-o",
        "BatchMode=yes",
      ]),
      UTF8_OPTS,
    );
    return {
      reachable: true,
      daemonRunning:
        !result.includes("OFFLINE") && !result.includes("No daemon"),
    };
  } catch {
    return { reachable: false, daemonRunning: false };
  }
}

export function startLocalDaemon(run: ArgvRunner = runArgv): void {
  run("shipwright", ["daemon", "start", "--detach"], {
    timeout: 10000,
    stdio: PIPE_STDIO,
  });
}

export function stopLocalDaemon(run: ArgvRunner = runArgv): void {
  try {
    run("shipwright", ["daemon", "stop"], {
      timeout: 10000,
      stdio: PIPE_STDIO,
    });
  } catch {
    // may fail if already stopped
  }
}

export function triggerDaemonPatrol(): void {
  const patrol = spawn("shipwright", ["daemon", "patrol", "--once"], {
    detached: true,
    stdio: "ignore",
  });
  patrol.on("error", () => {
    // e.g. shipwright not on PATH: nothing to report after the response has gone
  });
  patrol.unref();
}
