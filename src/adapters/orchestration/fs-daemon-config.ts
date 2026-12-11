import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { type DaemonConfigStore, DEFAULT_CONFIG_PATH } from "../../contexts/orchestration";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/** Reads and initializes the static user config file (default `.claude/daemon-config.json`). */
export class FsDaemonConfigStore implements DaemonConfigStore {
  constructor(private readonly cwd: string) {}

  private resolvePath(path?: string): string {
    const target = path || DEFAULT_CONFIG_PATH;
    return isAbsolute(target) ? target : resolve(this.cwd, target);
  }

  async readConfig(path?: string): Promise<Result<unknown | null, AdapterError>> {
    const full = this.resolvePath(path);
    if (!existsSync(full)) return ok(null);
    try {
      return ok(JSON.parse(readFileSync(full, "utf8")) as unknown);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err({ kind: "failed", message: `Failed to parse config at ${full}: ${msg}` });
    }
  }

  async writeDefaultConfig(
    path: string,
    content: string,
  ): Promise<Result<"created" | "exists", AdapterError>> {
    const full = this.resolvePath(path);
    if (existsSync(full)) return ok("exists");
    try {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, { encoding: "utf8", mode: 0o600 });
      return ok("created");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err({ kind: "failed", message: `Failed to write config at ${full}: ${msg}` });
    }
  }
}
