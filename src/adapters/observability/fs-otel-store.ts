/** Run history + webhook adapter for `shipwright otel`. */
import type { OtelStore } from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import type { RunEvent } from "../../shared/kernel/run-history";
import type { RunHistoryReader } from "../state/run-history-reader";

export class FsOtelStore implements OtelStore {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly history: RunHistoryReader,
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

  async readEvents(): Promise<readonly RunEvent[]> {
    return this.history.events();
  }

  async readQueueDepth(): Promise<number> {
    return (await this.history.queuedIssues()).length;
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
