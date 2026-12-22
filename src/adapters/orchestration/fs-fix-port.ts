/** FS/Process adapter for `shipwright fix` (multi-repo parallel pipeline runner). */

import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { FixPort, FixRunOptions, RepoPipelineOutcome } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { withStateLease } from "../state/state-lease";

/** A whole pipeline, with its builds and reviews: the same limit as for one that the daemon starts. */
const PIPELINE_LIMIT_MS = 6 * 60 * 60_000;
const FIX_EVENTS_RUN_ID = "fix-events";
const EVENTS_FILE_NAME = "events" + ".jsonl";

function toStringEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function findExecutableInPath(name: string, pathEnv: string | undefined): string | null {
  for (const dir of (pathEnv ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export class FsFixPort implements FixPort {
  private readonly home: string;
  private readonly shipwrightDir: string;
  private readonly eventsFilePath: string;
  private readonly childEnv: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly repoRoot: string,
  ) {
    this.home = resolvePaths(env).home;
    this.shipwrightDir = join(this.home, ".shipwright");
    this.eventsFilePath = env.EVENTS_FILE?.trim() || join(this.shipwrightDir, EVENTS_FILE_NAME);
    this.childEnv = toStringEnv(env);
  }

  homeDir(): string {
    return this.home;
  }

  fixDir(): string {
    return this.shipwrightDir;
  }

  readTextFile(filePath: string): string | null {
    try {
      return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
    } catch {
      return null;
    }
  }

  dirExists(dirPath: string): boolean {
    try {
      return statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  }

  isGitRepo(dirPath: string): boolean {
    return this.dirExists(join(dirPath, ".git"));
  }

  listSessionStateFiles(): readonly string[] {
    if (!this.dirExists(this.shipwrightDir)) return [];
    const suffix = "." + "json";
    return readdirSync(this.shipwrightDir)
      .filter((f) => f.startsWith("fix-") && f.endsWith(suffix))
      .sort(byCodeUnit)
      .reverse()
      .map((f) => join(this.shipwrightDir, f));
  }

  ensureDir(dirPath: string): void {
    mkdirSync(dirPath, { recursive: true });
  }

  writeStateFile(filePath: string, serializedText: string): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, serializedText, "utf8");
    renameSync(tmp, filePath);
  }

  writeRepoLog(logPath: string, content: string): void {
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, content, "utf8");
  }

  private resolvePipelineArgv(): readonly string[] {
    const bin =
      findExecutableInPath("shipwright", this.env.PATH) ?? join(this.repoRoot, "scripts", "sw");
    return [bin, "pipeline"];
  }

  /** Puts the repository on a new branch. Returns why that did not work, or null. */
  private async prepareFixBranch(repoPath: string, branchName: string): Promise<string | null> {
    const refRes = await this.runner.run({
      argv: ["git", "symbolic-ref", "refs/remotes/origin/HEAD"],
      cwd: repoPath,
      env: this.childEnv,
      timeoutMs: 10_000,
    });
    const base =
      refRes.exitCode === 0 && refRes.stdout.trim()
        ? refRes.stdout.trim().replace(/^refs\/remotes\/origin\//, "")
        : "main";
    let why = "";
    for (const from of [`origin/${base}`, base]) {
      const made = await this.runner.run({
        argv: ["git", "checkout", "-b", branchName, from],
        cwd: repoPath,
        env: this.childEnv,
        timeoutMs: 10_000,
      });
      if (made.exitCode === 0) return null;
      why = made.stderr.trim();
    }
    return `Cannot create the branch ${branchName}: ${why}`;
  }

  async runRepoPipeline(
    repoPath: string,
    branchName: string,
    opts: FixRunOptions,
  ): Promise<RepoPipelineOutcome> {
    const started = Date.now();
    // Without a branch of its own the work would land on whatever is checked out.
    const problem = await this.prepareFixBranch(repoPath, branchName);
    if (problem) return { ok: false, logOutput: problem, durationSecs: 0 };
    const argv = [
      ...this.resolvePipelineArgv(),
      "start",
      "--goal",
      opts.goal,
      "--pipeline",
      opts.template,
      "--skip-gates",
    ];
    if (opts.model) argv.push("--model", opts.model);
    if (opts.effort) argv.push("--effort", opts.effort);
    if (opts.fallbackModel) argv.push("--fallback-model", opts.fallbackModel);

    const pipeRes = await this.runner.run({
      argv,
      cwd: repoPath,
      env: this.childEnv,
      timeoutMs: PIPELINE_LIMIT_MS,
    });
    const logOutput = [pipeRes.stdout, pipeRes.stderr].filter(Boolean).join("\n");
    const durationSecs = Math.max(0, Math.floor((Date.now() - started) / 1000));
    return { ok: pipeRes.exitCode === 0, logOutput, durationSecs };
  }

  async emitEventLine(
    type: string,
    fields: Readonly<Record<string, string | number>>,
    jsonlLine: string,
  ): Promise<void> {
    mkdirSync(dirname(this.eventsFilePath), { recursive: true });
    appendFileSync(this.eventsFilePath, jsonlLine, "utf8");
    await withStateLease(this.durability, FIX_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data: fields,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  nowEpoch(): number {
    return Math.floor(Date.now() / 1000);
  }
}

export function buildFixPort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: ProcessRunner,
  repoRoot: string,
): FixPort {
  return new FsFixPort(runner, durability, env, repoRoot);
}
