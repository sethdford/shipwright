/** Live HTTP adapter for `shipwright shadow replay` (F5: all fetch I/O in src/adapters). */
import type { ShadowHttpPort, ShadowResponse, ShadowTraceEntry } from "../../contexts/delivery";

export class FetchShadowHttpAdapter implements ShadowHttpPort {
  constructor(private readonly timeoutMs = 5_000) {}

  async send(baseUrl: string, req: ShadowTraceEntry): Promise<ShadowResponse> {
    const path = req.path.startsWith("/") ? req.path : `/${req.path}`;
    const url = `${baseUrl.replace(/\/$/, "")}${path}`;
    const t0 = performance.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(url, {
          method: req.method.toUpperCase(),
          headers: req.headers ? { ...req.headers } : undefined,
          body: req.body,
          signal: controller.signal,
        });
        const body = await res.text();
        return {
          status: res.status,
          body,
          latencyMs: Math.round((performance.now() - t0) * 100) / 100,
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        status: 0,
        body: "",
        latencyMs: Math.round((performance.now() - t0) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
