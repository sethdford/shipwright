import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { OwnCheckout, PipelinePlacePort } from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { buildEnvPorts } from "../env/build-env-ports";
import { checkoutPreparer, PREPARE_ENV } from "../env/prepare-checkout";
import { isDirectory } from "../files";
import { daemonWorktreeRoot } from "../orchestration/daemon-worktree";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";
import { FsWorkspaceStore } from "../state/fs-workspace-store";

export interface PlaceSettings {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stateDir: string;
  readonly swBin: string;
  /** Installs the project's packages in a new checkout. */
  readonly prepare: (dir: string) => Promise<string>;
}

export function buildPipelinePlace(
  env: PlaceSettings["env"],
  shipwrightRoot: string,
  durability: () => Durability,
): PipelinePlacePort {
  const full = { ...env, [PREPARE_ENV]: "full" };
  const prepare = checkoutPreparer(full, () => buildEnvPorts(env, shipwrightRoot, durability));
  return new ProcessPipelinePlace(new BunProcessRunner({ reapGroup: true }), {
    env,
    stateDir: resolvePaths(env).stateDir,
    swBin: join(shipwrightRoot, "scripts", "sw"),
    prepare: async (dir) => (await prepare?.(dir)) ?? "",
  });
}

const failed = (message: string) => err<AdapterError>({ kind: "failed", message });

/** Moves this process, because the ports of a run take the folder that the process is in. */
export class ProcessPipelinePlace implements PipelinePlacePort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly settings: PlaceSettings,
  ) {}

  private git(cwd: string, ...args: readonly string[]) {
    return runOrFail(this.runner, { argv: ["git", ...args], cwd, timeoutMs: 60_000 });
  }

  readonly enter = (dir: string): Result<void, AdapterError> => {
    if (!isDirectory(dir)) return failed(`Not a folder: ${dir}`);
    process.chdir(resolve(dir));
    return ok(undefined);
  };

  readonly ownCheckout = async (name: string): Promise<Result<OwnCheckout, AdapterError>> => {
    const top = await this.git(process.cwd(), "rev-parse", "--show-toplevel");
    const root = top.stdout.trim();
    if (top.exitCode !== 0 || !root) return failed(`Not a git repository: ${process.cwd()}`);
    const folder = `${basename(root)}-pipeline-${name}`;
    const path = join(daemonWorktreeRoot(this.settings.stateDir), folder);
    if (existsSync(path)) {
      const ways = `Go on there (cd ${path} && shipwright pipeline resume), or remove it (git worktree remove --force ${path})`;
      return failed(`An earlier run left its checkout. ${ways}`);
    }
    mkdirSync(dirname(path), { recursive: true });
    const added = await this.git(root, "worktree", "add", "--detach", path, "HEAD");
    if (added.exitCode !== 0) return failed(added.stderr.trim() || "git worktree add failed");
    const packages = await this.settings.prepare(path);
    process.chdir(path);
    return ok({ path, packages, remove: () => this.leave(root, path) });
  };

  private async leave(root: string, path: string): Promise<Result<void, AdapterError>> {
    process.chdir(root);
    const gone = await this.git(root, "worktree", "remove", "--force", path);
    return gone.exitCode === 0 ? ok(undefined) : failed(gone.stderr.trim());
  }

  readonly inBackground = async (args: readonly string[], logName: string) => {
    const { env, stateDir, swBin } = this.settings;
    const logPath = join(stateDir, "logs", `${logName}.log`);
    const store = new FsWorkspaceStore(this.runner, env, process.cwd());
    return { pid: await store.spawnDetached([swBin, ...args], { logPath }), logPath };
  };
}
