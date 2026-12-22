/** F5 & F9-compliant adapter for `shipwright redteam` with zero-token sandboxed PoC execution. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { PocExecutionResult, RedteamPort, SupplyChainAsset } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { testEnv } from "../process/bash-command-runner";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { appendStateEntry } from "../state/state-lease";

const REDTEAM_STREAM = "quality:redteam";

function splitArgv(command: string): string[] {
  return command.trim().split(/\s+/).filter(Boolean);
}

function walkAssets(root: string, dir: string, out: SupplyChainAsset[]): void {
  if (!existsSync(dir)) return;
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walkAssets(root, full, out);
      } else if (ent.isFile() && /\.(?:md|json)$/i.test(ent.name)) {
        const content = readFileSync(full, "utf8");
        out.push({
          path: relative(root, full),
          sha256: createHash("sha256").update(content).digest("hex"),
          bytes: statSync(full).size,
          content,
        });
      }
    }
  } catch {
    /* ignore unreadable directory */
  }
}

export class FsRedteamPort implements RedteamPort {
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  private resolvePath(p: string): string {
    return isAbsolute(p) ? p : join(this.cwd(), p);
  }

  async gitDiff(baseRef: string): Promise<string | null> {
    try {
      const r = await this.runner.run({
        argv: ["git", "diff", `${baseRef}...HEAD`],
        cwd: this.cwd(),
        timeoutMs: 10_000,
      });
      if (r.exitCode !== 0) return null;
      if (r.stdout.trim()) return r.stdout;
      const wt = await this.runner.run({
        argv: ["git", "diff"],
        cwd: this.cwd(),
        timeoutMs: 10_000,
      });
      return wt.exitCode === 0 ? wt.stdout : null;
    } catch {
      return null;
    }
  }

  async runSandboxedPoc(command: string): Promise<PocExecutionResult> {
    const argv = splitArgv(command);
    if (argv.length === 0) {
      return { command, exitCode: 1, exploited: false, stdout: "", stderr: "empty PoC command" };
    }
    try {
      const r = await this.runner.run({
        argv,
        cwd: this.cwd(),
        env: testEnv(this.env),
        timeoutMs: 15_000,
      });
      // Convention: PoC exits non-zero OR prints EXPLOIT_CONFIRMED when exploit succeeds.
      const exploited = r.exitCode !== 0 || /EXPLOIT_CONFIRMED/i.test(`${r.stdout}\n${r.stderr}`);
      return {
        command,
        exitCode: r.exitCode,
        exploited,
        stdout: r.stdout.slice(0, 2000),
        stderr: r.stderr.slice(0, 2000),
      };
    } catch (e) {
      return {
        command,
        exitCode: 1,
        exploited: true,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async listSupplyChainAssets(): Promise<readonly SupplyChainAsset[]> {
    const root = this.cwd();
    const out: SupplyChainAsset[] = [];
    walkAssets(root, join(root, ".claude", "skills"), out);
    for (const name of [".mcp.json", ".claude/mcp.json", ".claude/settings.json"]) {
      const full = join(root, name);
      if (existsSync(full) && statSync(full).isFile()) {
        const content = readFileSync(full, "utf8");
        out.push({
          path: name,
          sha256: createHash("sha256").update(content).digest("hex"),
          bytes: statSync(full).size,
          content,
        });
      }
    }
    return out;
  }

  async readText(path: string): Promise<string | null> {
    const res = await this.artifacts.read(this.resolvePath(path));
    return res.ok ? res.value : null;
  }

  async writeText(path: string, text: string): Promise<void> {
    await this.artifacts.write(this.resolvePath(path), text);
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await appendStateEntry(this.durability, REDTEAM_STREAM, type, this.nowIso(), data);
  }
}
