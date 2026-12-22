/**
 * Shipwright v18.0 (ADR-0043): 4 live zero-API-key demo stages executing all 6 Deep-Frontier
 * pillars (`protocol --inductive`, `zk --circuit`, `enclave`, `compose`, `chaos`, `autopilot`),
 * bringing `shipwright demo` to 43 verified stages.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { DemoStageResult } from "../domain/demo";

type ResolveArgv = (ws: WorkspaceStore, args: readonly string[]) => Promise<readonly string[]>;

async function timed(
  id: string,
  title: string,
  fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  try {
    const r = await fn();
    return { id, title, passed: r.passed, durationMs: Date.now() - start, detail: r.detail };
  } catch (err: unknown) {
    return {
      id,
      title,
      passed: false,
      durationMs: Date.now() - start,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function parseJson(raw: string): Record<string, unknown> {
  try {
    const p = JSON.parse(raw.trim());
    return p && typeof p === "object" ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function stageV18InductiveZk(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v18-inductive-zk",
    "v18.0 Pillars 1-2: Unbounded k-Induction+Lean4 & Rust 255-bit ZK Circuit",
    async () => {
      const [ind, zk] = await Promise.all([
        ws.run(await resolve(ws, ["protocol", "--inductive", "--json"]), { timeoutMs: 30_000 }),
        ws.run(await resolve(ws, ["zk", "--circuit", "--json"]), { timeoutMs: 30_000 }),
      ]);
      const d1 = parseJson(ind.stdout);
      const d2 = parseJson(zk.stdout);
      const ok =
        ind.exitCode === 0 && d1.passed === true && zk.exitCode === 0 && d2.passed === true;
      return {
        passed: ok,
        detail: `kIndLease=${String(d1.leaseUnboundedProved)} lean4=${String(d1.lean4Verified)} zk255=${String(d2.pedersenBalanceProved)} cdsRange=${String(d2.cdsBitRangeSloProved)}`,
      };
    },
  );
}

async function stageV18Enclave(ws: WorkspaceStore, resolve: ResolveArgv): Promise<DemoStageResult> {
  return timed(
    "v18-enclave",
    "v18.0 Pillar 3: RFC 6962 Transparency Log & Hardware Enclave Quote",
    async () => {
      const res = await ws.run(await resolve(ws, ["enclave", "demo", "--json"]), {
        timeoutMs: 20_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.rfc6962ConsistencyProved === true;
      return {
        passed: ok,
        detail: `rfc6962Inc=${String(d.rfc6962InclusionProved)} cons=${String(d.rfc6962ConsistencyProved)} splitViewBlocked=${String(d.splitViewHistoryRewriteRejected)} quote=${String(d.hardwareQuoteVerified)}`,
      };
    },
  );
}

async function stageV18ComposeChaos(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v18-compose-chaos",
    "v18.0 Pillars 4-5: Assume-Guarantee Compose & ddmin Chaos Synthesizer",
    async () => {
      const [comp, ch] = await Promise.all([
        ws.run(await resolve(ws, ["compose", "demo", "--json"]), { timeoutMs: 25_000 }),
        ws.run(await resolve(ws, ["chaos", "demo", "--json"]), { timeoutMs: 25_000 }),
      ]);
      const d1 = parseJson(comp.stdout);
      const d2 = parseJson(ch.stdout);
      const ok =
        comp.exitCode === 0 && d1.passed === true && ch.exitCode === 0 && d2.passed === true;
      return {
        passed: ok,
        detail: `safeMesh=${String(d1.safeMeshProved)} stormBlocked=${String(d1.retryStormRejected)} chaosSynth=${String(d2.invariantsSynthesized ?? 0)}`,
      };
    },
  );
}

async function stageV18Autopilot(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v18-autopilot",
    "v18.0 Pillar 6: Live Closed-Loop Proof-Carrying Autopilot",
    async () => {
      const res = await ws.run(await resolve(ws, ["autopilot", "demo", "--json"]), {
        timeoutMs: 35_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true;
      return {
        passed: ok,
        detail: `runId=${String(d.runId ?? "?")} digest=${String(d.receiptDigest ?? "").slice(0, 12)}`,
      };
    },
  );
}

export async function collectV18Stages(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<readonly DemoStageResult[]> {
  return [
    await stageV18InductiveZk(ws, resolve),
    await stageV18Enclave(ws, resolve),
    await stageV18ComposeChaos(ws, resolve),
    await stageV18Autopilot(ws, resolve),
  ];
}
