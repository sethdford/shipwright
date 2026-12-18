/** Filesystem + webhook adapter for `shipwright otel`. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OtelEventRow, OtelStore } from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";

export class FsOtelStore implements OtelStore {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly home: string,
    private readonly env?: Readonly<Record<string, string | undefined>>,
  ) {}

  private procEnv(): Record<string, string> | undefined {
    if (!this.env) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  async readEvents(): Promise<readonly OtelEventRow[]> {
    const path = join(this.home, ".shipwright", "events.jsonl");
    if (!existsSync(path)) return [];
    const out: OtelEventRow[] = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const s = line.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s) as OtelEventRow);
      } catch {
        // skip malformed line
      }
    }
    return out;
  }

  async readQueueDepth(): Promise<number> {
    const statePath = join(this.home, ".shipwright", "daemon-state.json");
    if (!existsSync(statePath)) return 0;
    try {
      const parsed = JSON.parse(readFileSync(statePath, "utf8")) as { queued?: unknown[] };
      return Array.isArray(parsed.queued) ? parsed.queued.length : 0;
    } catch {
      return 0;
    }
  }

  async postJson(
    url: string,
    body: string,
  ): Promise<{ readonly ok: boolean; readonly message: string }> {
    try {
      const res = await this.runner.run({
        argv: [
          "curl",
          "-sf",
          "-X",
          "POST",
          "-H",
          "Content-Type: application/json",
          "-d",
          body,
          url,
        ],
        env: this.procEnv(),
      });
      return res.exitCode === 0
        ? { ok: true, message: res.stdout.trim() || "ok" }
        : { ok: false, message: res.stderr.trim() || `curl exited ${res.exitCode}` };
    } catch (e) {
      return { ok: false, message: String(e) };
    }
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }
}
