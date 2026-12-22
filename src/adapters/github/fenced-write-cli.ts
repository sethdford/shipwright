#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { idempotencyKey } from "../../shared/kernel/durability";
/**
 * F10 fenced GitHub & git-push CLI bridge for bash scripts during the strangler migration.
 *
 * Every call acquires a live SQLite durability lease (FenceToken) and records its IdempotencyKey
 * in SideEffects via GhGithubWriter before invoking `gh` or `git push`.
 */
import { readFlags } from "../../shared/kernel/flags";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { SqliteDurability } from "../durability/sqlite";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";
import { GhGithubWriter } from "./gh-github-writer";
import { runFencedGitPush } from "./gh-writer-git";

interface ParsedCli {
  readonly mode: "gh-write" | "git-push";
  readonly key: string | undefined;
  readonly dir: string;
  readonly timeoutMs: number | undefined;
  readonly readStdin: boolean;
  readonly cmdArgs: readonly string[];
}

const BRIDGE_OPTIONS = ["--key", "--dir", "--timeout"];

export function parseBridgeArgs(argv: readonly string[], cwd: string): ParsedCli | string {
  const [mode, ...rest] = argv;
  if (mode !== "gh-write" && mode !== "git-push") return `unknown mode: ${mode ?? "(missing)"}`;
  // The own options come first. From the first other word on, everything belongs to the command.
  let i = 0;
  while (i < rest.length) {
    const arg = rest[i] ?? "";
    if (arg === "--stdin") i += 1;
    else if (BRIDGE_OPTIONS.includes(arg) && i + 1 < rest.length) i += 2;
    else break;
  }
  const flags = readFlags(rest.slice(0, i), BRIDGE_OPTIONS);
  const cmdArgs = rest.slice(rest[i] === "--" ? i + 1 : i);
  const timeout = flags.value("--timeout");
  const secs = Number(timeout);
  if (timeout !== undefined && !(secs > 0 && Number.isFinite(secs))) return "invalid --timeout";
  if (mode === "gh-write" && cmdArgs.length === 0) return "missing gh arguments";
  return {
    mode,
    key: flags.value("--key"),
    dir: flags.value("--dir") ?? cwd,
    timeoutMs: timeout === undefined ? undefined : Math.round(secs * 1000),
    readStdin: flags.has("--stdin"),
    cmdArgs,
  };
}

function wantsStdin(args: readonly string[], explicit: boolean): boolean {
  if (explicit) return true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === "--input" || a === "--body-file" || a === "-F") && args[i + 1] === "-") return true;
    if (a === "--input=-" || a === "--body-file=-") return true;
  }
  return false;
}

interface BridgeOpts {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly runner?: ProcessRunner;
  readonly stdinText?: () => Promise<string>;
}

async function readBridgeStdin(parsed: ParsedCli, opts: BridgeOpts): Promise<string | undefined> {
  if (parsed.mode !== "gh-write" || !wantsStdin(parsed.cmdArgs, parsed.readStdin)) return undefined;
  return opts.stdinText ? opts.stdinText() : new Response(Bun.stdin.stream()).text();
}

export async function runBridge(
  argv: readonly string[],
  opts: BridgeOpts = {},
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  const parsed = parseBridgeArgs(argv, opts.cwd ?? process.cwd());
  if (typeof parsed === "string")
    return { exitCode: 2, stdout: "", stderr: `f10-bridge: ${parsed}\n` };
  const stateDir = resolvePaths(opts.env ?? process.env).stateDir;
  mkdirSync(stateDir, { recursive: true });
  const durability = SqliteDurability.open(join(stateDir, "durability.db"));
  try {
    const runner = opts.runner ?? new BunProcessRunner();
    const writer = new GhGithubWriter(runner, durability.sideEffects);
    const key = parsed.key
      ? idempotencyKey("bash-f10", parsed.key)
      : idempotencyKey("bash-f10", parsed.mode, randomUUID());
    const stdin = await readBridgeStdin(parsed, opts);
    const res = await withStateLease(durability, `bash-f10:${parsed.mode}`, (fence) =>
      parsed.mode === "gh-write"
        ? writer.runFencedGh(fence, key, parsed.cmdArgs, stdin, parsed.timeoutMs)
        : runFencedGitPush(
            runner,
            durability.sideEffects,
            fence,
            key,
            parsed.dir,
            parsed.cmdArgs,
            parsed.timeoutMs,
          ),
    );
    return res.ok
      ? { exitCode: 0, stdout: res.value, stderr: "" }
      : { exitCode: 1, stdout: "", stderr: `${res.error.message}\n` };
  } finally {
    durability.close();
  }
}

if (import.meta.main) {
  const r = await runBridge(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exit(r.exitCode);
}
