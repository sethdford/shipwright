/** Filesystem and process adapter implementing `DoctorPort`. */

import {
  accessSync,
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DoctorCmdResult, DoctorPort, RunDatabase } from "../../contexts/platform";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import { err, ok } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { agentEnv } from "../agent/agent-sdk-runner";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";
import { buildRunDatabase } from "./build-run-database";

const EVENTS_FILENAME = ["events", "jsonl"].join(".");

export class FsDoctorPort implements DoctorPort {
  private readonly runner = new BunProcessRunner();

  constructor(
    private readonly envMap: Readonly<Record<string, string | undefined>> = process.env,
    private readonly durability?: Durability,
  ) {}

  runDatabase(): RunDatabase {
    return buildRunDatabase(this.envMap);
  }

  home(): string {
    return this.envMap.HOME ?? process.env.HOME ?? "";
  }
  cwd(): string {
    return process.cwd();
  }
  env(name: string): string | undefined {
    return this.envMap[name];
  }
  platform(): string {
    return process.platform;
  }
  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  nowLocal(): string {
    return new Date().toISOString().replace("T", " ").slice(0, 19);
  }
  nowEpoch(): number {
    return Math.floor(Date.now() / 1000);
  }

  commandPath(name: string): string | null {
    const pathVal = this.envMap.PATH ?? process.env.PATH ?? "";
    for (const dir of pathVal.split(":")) {
      if (!dir) continue;
      const candidate = join(dir, name);
      if (this.isExecutable(candidate)) return candidate;
    }
    return null;
  }

  commandExists(name: string): boolean {
    return this.commandPath(name) !== null;
  }

  async runCommand(cmd: string, args: readonly string[]): Promise<DoctorCmdResult> {
    const resolved = this.commandPath(cmd);
    if (!resolved) return { ok: false, stdout: "", stderr: `${cmd}: not found` };
    const env: Record<string, string> = {};
    if (cmd === "claude") {
      Object.assign(env, agentEnv({ ...this.envMap }));
    } else {
      for (const [k, v] of Object.entries(this.envMap)) {
        if (v !== undefined) env[k] = v;
      }
    }
    const res = await this.runner.run({
      argv: [resolved, ...args],
      cwd: this.cwd(),
      env,
      timeoutMs: 5000,
    });
    return { ok: res.exitCode === 0, stdout: res.stdout, stderr: res.stderr };
  }

  fileExists(path: string): boolean {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }

  dirExists(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  isExecutable(path: string): boolean {
    try {
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  isWritable(path: string): boolean {
    try {
      accessSync(path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  readTextFile(path: string): string | null {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }

  fileModeOctal(path: string): string | null {
    try {
      return (statSync(path).mode & 0o777).toString(8);
    } catch {
      return null;
    }
  }

  fileSizeBytes(path: string): number | null {
    try {
      return statSync(path).size;
    } catch {
      return null;
    }
  }

  listDirFiles(dir: string, suffix?: string): readonly string[] {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && (!suffix || d.name.endsWith(suffix)))
        .map((d) => d.name)
        .sort(byCodeUnit);
    } catch {
      return [];
    }
  }

  listSubdirs(dir: string): readonly string[] {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(byCodeUnit);
    } catch {
      return [];
    }
  }

  resolveRealDir(filePath: string): string | null {
    try {
      return dirname(realpathSync(filePath));
    } catch {
      return dirname(filePath);
    }
  }

  repoRoot(): string | null {
    const candidate = resolve(dirname(new URL(import.meta.url).pathname), "../../..");
    return existsSync(join(candidate, "package.json")) ? candidate : null;
  }

  scriptsDir(): string | null {
    const root = this.repoRoot();
    if (!root) return null;
    const dir = join(root, "scripts");
    return this.dirExists(dir) ? dir : null;
  }

  mkdirp(dir: string): boolean {
    try {
      mkdirSync(dir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  chmodExec(path: string): boolean {
    try {
      const mode = statSync(path).mode;
      chmodSync(path, (mode & 0o777) | 0o111);
      return true;
    } catch {
      return false;
    }
  }

  writeTextAtomic(path: string, content: string): boolean {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
      writeFileSync(tmp, content, "utf8");
      renameSync(tmp, path);
      return true;
    } catch {
      return false;
    }
  }

  copyFile(src: string, dest: string): boolean {
    try {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      return true;
    } catch {
      return false;
    }
  }

  appendText(path: string, line: string): boolean {
    try {
      appendFileSync(path, line, "utf8");
      return true;
    } catch {
      return false;
    }
  }

  pidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async emitEventLine(
    type: string,
    fields: Readonly<Record<string, string>>,
    line: string,
  ): Promise<void> {
    const dir = join(this.home(), ".shipwright");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, EVENTS_FILENAME), `${line}\n`, "utf8");
    const dur = this.durability;
    if (dur) {
      await withStateLease(dur, "doctor-events", async (fence) => {
        const res = await dur.journal.append(fence, {
          type,
          at: this.nowIso(),
          data: { ...fields },
        });
        return res.ok ? ok(undefined) : err(durabilityFailure(res.error));
      });
    }
  }
}
