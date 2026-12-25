// Allowlisted subprocess operations for the dashboard server (git worktree
// inspection, gh issue/PR reads, ssh to registered machines, local daemon
// control). Every call uses execFileSync or spawn with an argv array — never a
// shell string — and validates all inputs at the boundary (#8534, F12).

import {
  type ExecFileSyncOptions,
  execFile,
  execFileSync,
  spawn,
} from "node:child_process";
import { join } from "node:path";
import { type IssueRef, issueNumber, issueRepo, parseIssueRef } from "./issue-ref.js";
import {
  isValidShipwrightPath,
  isValidSshHost,
  isValidSshUser,
  isValidWorkerCount,
  sshArgv,
} from "./machine-validators";
import { createTreeOps } from "./process-tree";
import { type ProcInfo, parsePsTable } from "./process-tree-matcher";
import {
  formatGithubIssueSummary,
  parseWorktreeChangedFiles,
  parseWorktreeStat,
} from "./worktree-parsers";


export {
  isSignalablePid,
  isValidShipwrightPath,
  isValidSshHost,
  isValidSshUser,
  isValidWorkerCount,
  SHIPWRIGHT_PATH_RE,
  SSH_HOST_RE,
  SSH_USER_RE,
  signalPid,
  sshArgv,
  validateMachineFields,
} from "./machine-validators";
export type { TreeJob, TreeSignalResult } from "./process-tree";
export {
  isPipelineFor,
  type ProcInfo,
  parsePsTable,
  processTree,
  protectedPids,
  rootRefusal,
} from "./process-tree-matcher";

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
  let stats = { files_changed: 0, insertions: 0, deletions: 0 };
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
    stats = parseWorktreeStat(
      run("git", ["diff", "HEAD", "--stat", "--no-color"], opts).trim(),
    );
  } catch {
    // ignore missing HEAD / git failure
  }
  return { diff, stats };
}

export function readWorktreeChangedFiles(
  worktreeBase: string,
  run: ArgvRunner = runArgv,
): Array<{ path: string; status: string }> {
  try {
    const raw = run("git", ["diff", "HEAD", "--name-status", "--no-color"], {
      ...UTF8_OPTS,
      cwd: worktreeBase,
    }).trim();
    return parseWorktreeChangedFiles(raw);
  } catch {
    return [];
  }
}

export function fetchGithubIssueSummary(
  issue: IssueRef,
  run: ArgvRunner = runArgv,
): Record<string, unknown> {
  const ref = parseIssueRef(issue);
  if (!ref) return { configured: false };
  const repo = issueRepo(ref);
  const where = repo ? ["--repo", repo] : [];
  try {
    const issueRaw = run(
      "gh",
      [
        "issue",
        "view",
        String(issueNumber(ref)),
        ...where,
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
        `issue-${issueNumber(ref)}`,
        ...where,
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
    // not on PATH: nothing to report after the response has gone
  });
  patrol.unref();
}

const SHIPWRIGHT = join(import.meta.dirname, "..", "..", "scripts", "sw");
const FEED_OPTS = { encoding: "utf8" as const, timeout: 30_000, maxBuffer: 64 * 1024 * 1024 };

/** Runs this shipwright's own command; resolves with what it prints, rejects with what went wrong. */
function shipwright(argv: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(SHIPWRIGHT, argv, FEED_OPTS, (error, stdout, stderr) =>
      error ? reject(new Error(stderr.trim().replace(/^✗ /, "") || error.message)) : resolve(stdout.trim()),
    );
  });
}

/** The runs as this shipwright's own commands see them (services/factory-feed.ts). */
export const readFactoryFeed = (): Promise<string> => shipwright(["dashboard", "feed"]);

/** Tells the open run of an issue: `text` is a message, the stage to approve, or why it is rejected. */
export async function answerRun(verb: "approve" | "reject" | "message", issue: IssueRef, text = ""): Promise<void> {
  await shipwright(["pipeline", verb, "--issue", String(issue), ...(text ? [`--text=${text}`] : [])]);
}

/** Acts on one verified event from GitHub; resolves with what the command says. */
export const processWebhook = (event: string, payload: string): Promise<string> =>
  shipwright(["webhook", "process", event, payload]);
/** What other agents may ask of this factory (services/a2a-tasks.ts). */
export const a2aCommands = {
  runTask: (argv: readonly string[]) => shipwright(["a2a", "task", ...argv]),
  checkSpec: (text: string) => shipwright(["spec-check", `--text=${text}`, "--json"]),
};
const PS_ARGS = ["-A", "-o", "pid=,ppid=,pgid=,uid=,stat=,lstart=,command="];
const PS_OPTS = {
  encoding: "utf8" as const,
  env: { ...process.env, LC_ALL: "C", LANG: "C" },
  maxBuffer: 16 * 1024 * 1024,
};

export function readProcessTable(): ProcInfo[] {
  return parsePsTable(execFileSync("ps", PS_ARGS, PS_OPTS));
}

export function readProcessTableAsync(): Promise<ProcInfo[]> {
  return new Promise((resolve, reject) => {
    execFile("ps", PS_ARGS, PS_OPTS, (err, stdout) =>
      err ? reject(err) : resolve(parsePsTable(stdout)),
    );
  });
}

export const { pauseTrees, resumeTrees, resumeLeftovers, stopTrees } =
  createTreeOps(readProcessTableAsync);
