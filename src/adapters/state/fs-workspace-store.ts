import { spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { ProcessResult, ProcessRunner, WorkspaceStore } from "../../shared/kernel/ports";
import type { RunEvent } from "../../shared/kernel/run-history";
import { FileReceiptKeyring } from "../delivery/receipt-keyring";
import { lessonRepo } from "../delivery/run-lessons";
import { resolvePaths } from "../paths";
import { childEnv } from "../process/child-env";
import { NodeArtifactStore } from "./node-artifact-store";
import { RunHistoryReader } from "./run-history-reader";

/**
 * F5-compliant `WorkspaceStore` implementation backed by `NodeArtifactStore` and `ProcessRunner`.
 */
export class FsWorkspaceStore implements WorkspaceStore {
  private readonly artifacts = new NodeArtifactStore();
  readonly home: string;
  readonly cwd: string;
  readonly packageRoot: string;
  readonly receiptKeys: FileReceiptKeyring;

  constructor(
    private readonly runner: ProcessRunner,
    readonly env: Readonly<Record<string, string | undefined>>,
    cwd: string,
  ) {
    this.home = resolvePaths(env).home;
    this.receiptKeys = new FileReceiptKeyring(this.home);
    this.cwd = cwd;
    this.packageRoot = resolve(import.meta.dir, "../../..");
  }

  private procEnv(extra: Readonly<Record<string, string | undefined>> = {}) {
    return { ...childEnv(this.env), ...childEnv(extra) };
  }

  async runEvents(): Promise<readonly RunEvent[]> {
    return RunHistoryReader.fromEnv(this.env).events();
  }

  repoName(): Promise<string | undefined> {
    return lessonRepo(this.runner, this.cwd).catch(() => undefined);
  }

  async readText(path: string): Promise<string | null> {
    const res = await this.artifacts.read(path);
    return res.ok ? res.value : null;
  }

  async writeText(path: string, content: string, mode?: number): Promise<void> {
    await this.artifacts.write(path, content);
    if (mode !== undefined) {
      try {
        chmodSync(path, mode);
      } catch {
        // ignore chmod failures on filesystems without POSIX permissions
      }
    }
  }

  async appendText(path: string, text: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, text, "utf8");
  }

  async exists(path: string): Promise<boolean> {
    return existsSync(path);
  }

  async listDir(dir: string): Promise<readonly string[]> {
    if (!existsSync(dir)) return [];
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  }

  async remove(path: string): Promise<void> {
    if (!existsSync(path)) return;
    rmSync(path, { recursive: true, force: true });
  }

  async run(
    argv: readonly string[],
    opts?: { readonly cwd?: string; readonly stdin?: string; readonly timeoutMs?: number },
  ): Promise<ProcessResult> {
    return this.runner.run({
      argv,
      cwd: opts?.cwd ?? this.cwd,
      env: this.procEnv(),
      stdin: opts?.stdin,
      timeoutMs: opts?.timeoutMs ?? 15_000,
    });
  }

  async spawnDetached(
    argv: readonly string[],
    opts?: {
      readonly cwd?: string;
      readonly logPath?: string;
      readonly env?: Readonly<Record<string, string | undefined>>;
    },
  ): Promise<number> {
    const [cmd, ...rest] = argv;
    if (!cmd) throw new Error("spawnDetached requires a non-empty argv");
    let fd: number | undefined;
    if (opts?.logPath) {
      mkdirSync(dirname(opts.logPath), { recursive: true });
      fd = openSync(opts.logPath, "a");
    }
    try {
      const child = spawn(cmd, rest, {
        cwd: opts?.cwd ?? this.cwd,
        env: this.procEnv(opts?.env),
        detached: true,
        stdio: fd !== undefined ? ["ignore", fd, fd] : "ignore",
      });
      child.unref();
      return child.pid ?? 0;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
