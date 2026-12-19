/** Application use case for `shipwright proof browser --url <url>` (F2). */
import {
  type BrowserCheckSpec,
  evaluateBrowserProof,
  isAllowedProofUrl,
  renderBrowserProof,
} from "../domain/browser-proof";

export interface BrowserHttpProbeResult {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly latencyMs: number;
  readonly sha256: string;
}

export interface BrowserHttpProbePort {
  fetchUrl(url: string): Promise<BrowserHttpProbeResult>;
}

export interface BrowserProofIO {
  out(line: string): void;
  err(line: string): void;
}

function parseBrowserArgs(args: readonly string[]): {
  readonly spec: BrowserCheckSpec;
  readonly json: boolean;
} {
  let url = "";
  let expectStatus = 200;
  const expectText: string[] = [];
  const forbidText: string[] = [];
  const json = args.includes("--json");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--url" && args[i + 1]) url = args[++i] ?? "";
    else if (args[i] === "--expect" && args[i + 1]) expectText.push(args[++i] ?? "");
    else if (args[i] === "--forbid" && args[i + 1]) forbidText.push(args[++i] ?? "");
    else if (args[i] === "--status" && args[i + 1]) {
      const n = Number(args[++i]);
      if (Number.isInteger(n) && n >= 100 && n <= 599) expectStatus = n;
    }
  }
  return { spec: { url, expectStatus, expectText, forbidText }, json };
}

export async function runBrowserProof(
  args: readonly string[],
  probe: BrowserHttpProbePort,
  io: BrowserProofIO,
): Promise<number> {
  const { spec, json } = parseBrowserArgs(args);
  if (!spec.url) {
    io.err("✗ proof browser requires --url <http://127.0.0.1:PORT/...|https://...>");
    return 2;
  }
  const allowed = isAllowedProofUrl(spec.url);
  if (!allowed.ok) {
    io.err(`✗ proof browser refused URL: ${allowed.reason}`);
    return 2;
  }
  const obs = await probe.fetchUrl(spec.url);
  const bundle = evaluateBrowserProof(
    spec,
    obs.status,
    obs.contentType,
    obs.body,
    obs.latencyMs,
    obs.sha256,
  );
  io.out(json ? JSON.stringify(bundle, null, 2) : renderBrowserProof(bundle));
  return bundle.passed ? 0 : 3;
}
