/**
 * Live local adapter for `shipwright twin` (F5).
 * Spins up an ephemeral loopback Bun HTTP production-twin server on port 0,
 * executes deterministic traffic replay with optional chaos fault injection,
 * optionally probes live Postgres when SHIPWRIGHT_DATABASE_URL is configured,
 * and tears down cleanly in finally.
 */
import {
  type ChaosFaultRule,
  isFaulty,
  type ReplayOutcome,
  type TwinManifest,
  type TwinReplayExecution,
  type TwinRouteSpec,
  type TwinRuntimePort,
} from "../../contexts/delivery";

/** Tells the replay that this answer had a fault. */
const FAULT_HEADER = "x-twin-fault";

function buildRouteTable(manifest: TwinManifest): Map<string, TwinRouteSpec> {
  const table = new Map<string, TwinRouteSpec>();
  for (const svc of manifest.services) {
    for (const r of svc.routes) table.set(`${r.method} ${r.path}`, r);
  }
  return table;
}

function findFault(manifest: TwinManifest, path: string): ChaosFaultRule | undefined {
  return manifest.faults.find((f) => f.targetPath === path && f.rate > 0);
}

async function probePostgres(dbUrl: string | undefined): Promise<boolean | undefined> {
  if (!dbUrl) return undefined;
  try {
    const parsed = new URL(dbUrl);
    const host = parsed.hostname || "127.0.0.1";
    const port = Number(parsed.port || 5432);
    const sock = await Bun.connect({
      hostname: host,
      port,
      socket: { data() {}, open() {}, close() {}, error() {} },
    });
    sock.end();
    return true;
  } catch {
    return false;
  }
}

function createTwinServer(manifest: TwinManifest, routes: Map<string, TwinRouteSpec>) {
  const asked = new Map<string, number>();
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const fault = findFault(manifest, path);
      const nth = (asked.get(path) ?? 0) + 1;
      asked.set(path, nth);
      const faulty = fault !== undefined && isFaulty(fault.rate, nth);
      const chaos: Record<string, string> = faulty ? { [FAULT_HEADER]: fault.fault } : {};
      if (faulty && fault.fault === "http-503") {
        return new Response(JSON.stringify({ chaos: true }), { status: 503, headers: chaos });
      }
      if (faulty && fault.latencyMs) await Bun.sleep(Math.min(200, fault.latencyMs));
      const route = routes.get(`${req.method} ${path}`);
      if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      return new Response(JSON.stringify(route.bodyJson), {
        status: route.status,
        headers: { "Content-Type": "application/json", ...chaos },
      });
    },
  });
}

export class LocalTwinRuntime implements TwinRuntimePort {
  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  async executeReplay(manifest: TwinManifest): Promise<TwinReplayExecution> {
    const server = createTwinServer(manifest, buildRouteTable(manifest));
    try {
      const outcomes: ReplayOutcome[] = [];
      for (const step of manifest.replay) {
        const t0 = performance.now();
        const res = await fetch(`http://127.0.0.1:${server.port}${step.path}`, {
          method: step.method,
        });
        const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
        const faultInjected = res.headers.has(FAULT_HEADER);
        const passed =
          res.status === step.expectStatus || (step.allowFaultRecovery === true && faultInjected);
        outcomes.push({
          id: step.id,
          path: step.path,
          status: res.status,
          latencyMs,
          faultInjected,
          passed,
        });
      }
      const postgresReachable = await probePostgres(this.env.SHIPWRIGHT_DATABASE_URL);
      return { outcomes, ...(postgresReachable !== undefined ? { postgresReachable } : {}) };
    } finally {
      server.stop(true);
    }
  }
}
