import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { CiWorkflowPort } from "../../contexts/integrations";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { withStateLease } from "../state/state-lease";

const CI_EVENTS_RUN_ID = "integrations:ci:events";

/** F5-compliant adapter for `shipwright ci`: reads/writes workflow YAML files and logs events to `Durability`. */
export class FsCiWorkflowPort implements CiWorkflowPort {
  constructor(
    private readonly durability: Durability,
    private readonly runner: ProcessRunner,
    private readonly shipwrightRoot: string,
    private readonly cwd: () => string = () => process.cwd(),
  ) {}

  private resolvePath(p: string): string {
    return isAbsolute(p) ? p : join(this.cwd(), p);
  }

  async readFile(path: string): Promise<Result<string, AdapterError>> {
    const abs = this.resolvePath(path);
    if (!existsSync(abs)) return err({ kind: "not_found", message: `File not found: ${path}` });
    try {
      return ok(readFileSync(abs, "utf8"));
    } catch (e) {
      return err({ kind: "failed", message: String(e) });
    }
  }

  async writeFile(path: string, content: string): Promise<Result<void, AdapterError>> {
    const abs = this.resolvePath(path);
    try {
      mkdirSync(dirname(abs), { recursive: true });
      const tmp = `${abs}.tmp.${process.pid}`;
      writeFileSync(tmp, content, "utf8");
      renameSync(tmp, abs);
      return ok(undefined);
    } catch (e) {
      return err({ kind: "failed", message: String(e) });
    }
  }

  async readTemplate(relativePath: string): Promise<Result<string, AdapterError>> {
    const abs = join(this.shipwrightRoot, "templates", relativePath);
    if (!existsSync(abs)) {
      return err({ kind: "not_found", message: `Template not found: ${abs}` });
    }
    try {
      return ok(readFileSync(abs, "utf8"));
    } catch (e) {
      return err({ kind: "failed", message: String(e) });
    }
  }

  async listWorkflowContents(dir: string): Promise<readonly string[]> {
    const abs = this.resolvePath(dir);
    if (!existsSync(abs)) return [];
    const out: string[] = [];
    for (const name of readdirSync(abs)) {
      if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
      try {
        out.push(readFileSync(join(abs, name), "utf8"));
      } catch {
        // skip unreadable
      }
    }
    return out;
  }

  async getRemoteUrl(repoDir: string): Promise<string | null> {
    const abs = this.resolvePath(repoDir);
    const res = await runOrFail(this.runner, {
      argv: ["git", "config", "--get", "remote.origin.url"],
      cwd: abs,
      timeoutMs: 10_000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) return null;
    return res.stdout.trim();
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, CI_EVENTS_RUN_ID, async (fence) => {
      const r = await this.durability.journal.append(fence, {
        type,
        at: new Date().toISOString(),
        data,
      });
      return r.ok ? ok(undefined) : err({ kind: "failed", message: r.error.message });
    });
  }
}
