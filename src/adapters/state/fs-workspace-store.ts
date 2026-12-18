import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import type { ProcessResult, ProcessRunner, WorkspaceStore } from "../../shared/kernel/ports";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "./node-artifact-store";

/**
 * F5-compliant `WorkspaceStore` implementation backed by `NodeArtifactStore` and `ProcessRunner`.
 */
export class FsWorkspaceStore implements WorkspaceStore {
  private readonly artifacts = new NodeArtifactStore();
  readonly home: string;
  readonly cwd: string;

  constructor(
    private readonly runner: ProcessRunner,
    readonly env: Readonly<Record<string, string | undefined>>,
    cwd: string,
  ) {
    this.home = resolvePaths(env).home;
    this.cwd = cwd;
  }

  private procEnv(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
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
}
