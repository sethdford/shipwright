/** Live HTTP/DOM fetch adapter with SHA-256 evidence digest for `shipwright proof browser` (F5). */
import { createHash } from "node:crypto";
import type { BrowserHttpProbePort, BrowserHttpProbeResult } from "../../contexts/quality";

export class FetchBrowserHttpProbe implements BrowserHttpProbePort {
  async fetchUrl(url: string): Promise<BrowserHttpProbeResult> {
    const t0 = performance.now();
    const res = await fetch(url, { redirect: "follow" });
    const body = await res.text();
    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    const sha256 = createHash("sha256").update(body).digest("hex");
    return {
      status: res.status,
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
      body,
      latencyMs,
      sha256,
    };
  }
}
