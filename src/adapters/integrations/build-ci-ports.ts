import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { CiFileStore, CiPorts } from "../../contexts/integrations";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { FsOrchestrationStore } from "../orchestration/fs-text-store";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";

class FsCiFileStore implements CiFileStore {
  constructor(private readonly cwd: string) {}

  exists(path: string): boolean {
    return existsSync(path);
  }

  readText(path: string): Result<string, AdapterError> {
    try {
      if (!existsSync(path)) return err({ kind: "not_found", message: `not found: ${path}` });
      return ok(readFileSync(path, "utf8"));
    } catch (cause) {
      return err({ kind: "failed", message: `read ${path}: ${String(cause)}` });
    }
  }

  writeText(path: string, content: string): Result<void, AdapterError> {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
      return ok(undefined);
    } catch (cause) {
      return err({ kind: "failed", message: `write ${path}: ${String(cause)}` });
    }
  }

  listWorkflowFiles(dir: string): readonly string[] {
    try {
      if (!existsSync(dir)) return [];
      return readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f));
    } catch {
      return [];
    }
  }

  basename(path: string): string {
    return basename(path);
  }

  resolveCwd(path: string): string {
    return isAbsolute(path) ? path : resolve(this.cwd, path);
  }

  join(...parts: string[]): string {
    return join(...parts);
  }
}

export function buildCiPorts(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  repoDir: string,
  durability: Durability,
  version: string,
): CiPorts {
  const paths = resolvePaths(env);
  const runner = new BunProcessRunner();
  const textStore = new FsOrchestrationStore(paths.home);
  const eventsPath = env.EVENTS_FILE || join(paths.home, ".shipwright", "events.jsonl");
  return {
    durability,
    fs: new FsCiFileStore(cwd),
    gitRemoteUrl: async (dir) => {
      const res = await runOrFail(runner, {
        argv: ["git", "config", "--get", "remote.origin.url"],
        cwd: dir,
        timeoutMs: 10_000,
      });
      return res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : null;
    },
    appendEventLine: (line) => {
      textStore.appendText(eventsPath, line);
    },
    repoDir,
    version,
    now: () => Date.now(),
  };
}
