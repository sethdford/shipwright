/**
 * Shipwright v17.0 (ADR-0042): 5 live zero-API-key demo stages executing
 * `protocol`, `zk`, `runtime`, `contract`, and `mesh` with real Z3 BMC/subtyping,
 * salted Merkle ZK disclosure, zero-crate Rust `runtime-guard-rs`, and WOTS A2A mesh.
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

async function stageV17Protocol(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v17-protocol",
    "v17.0 Pillar 1: Distributed Protocol Z3 BMC (Lease + Saga)",
    async () => {
      const res = await ws.run(await resolve(ws, ["protocol", "demo", "--json"]), {
        timeoutMs: 25_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.fencedLeaseProved === true;
      return {
        passed: ok,
        detail: `k=${String(d.horizonSteps ?? 6)} lease=${String(d.fencedLeaseProved)} splitBrainCaught=${String(d.splitBrainCounterexampleCaught)} saga=${String(d.distributedSagaProved)}`,
      };
    },
  );
}

async function stageV17Zk(ws: WorkspaceStore, resolve: ResolveArgv): Promise<DemoStageResult> {
  return timed("v17-zk", "v17.0 Pillar 2: Zero-Knowledge Selective-Disclosure Proof", async () => {
    const res = await ws.run(await resolve(ws, ["zk", "demo", "--json"]), { timeoutMs: 20_000 });
    const d = parseJson(res.stdout);
    const ok = res.exitCode === 0 && d.passed === true && d.zeroConfidentialLeak === true;
    return {
      passed: ok,
      detail: `disclosed=${String(d.disclosedCount ?? 0)} redacted=${String(d.redactedLeafCount ?? 0)} zeroLeak=${String(d.zeroConfidentialLeak)} tamperRejected=${String(d.tamperRejected)}`,
    };
  });
}

async function stageV17Runtime(ws: WorkspaceStore, resolve: ResolveArgv): Promise<DemoStageResult> {
  return timed(
    "v17-runtime",
    "v17.0 Pillar 3: Rust runtime-guard-rs + Z3 Drift Rollback",
    async () => {
      const res = await ws.run(await resolve(ws, ["runtime", "demo", "--json"]), {
        timeoutMs: 30_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.z3RollbackQuorumProved === true;
      return {
        passed: ok,
        detail: `rustGuard=${String(d.rustGuardProved)} driftsCaught=${String(d.driftDetectedCount ?? 0)} z3Rollback=${String(d.z3RollbackQuorumProved)}`,
      };
    },
  );
}

async function stageV17Contract(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v17-contract",
    "v17.0 Pillar 5: Formal API / Protobuf Liskov Z3 Prover",
    async () => {
      const res = await ws.run(await resolve(ws, ["contract", "demo", "--json"]), {
        timeoutMs: 20_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.safeEvolutionProved === true;
      return {
        passed: ok,
        detail: `safeEvolution=${String(d.safeEvolutionProved)} breakingCaught=${String(d.breakingChangeCaught)}`,
      };
    },
  );
}

async function stageV17Mesh(ws: WorkspaceStore, resolve: ResolveArgv): Promise<DemoStageResult> {
  return timed(
    "v17-mesh",
    "v17.0 Pillar 6: Federated Multi-Repo Proof Mesh & A2A Handoff",
    async () => {
      const res = await ws.run(await resolve(ws, ["mesh", "demo", "--json"]), {
        timeoutMs: 20_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.a2aHandoffVerified === true;
      return {
        passed: ok,
        detail: `repos=${String(d.verifiedRepos ?? 0)} transitive=${String(d.transitiveDependenciesChecked ?? 0)} a2a=${String(d.a2aHandoffVerified)} tamperRejected=${String(d.tamperRejected)}`,
      };
    },
  );
}

export async function collectV17Stages(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<readonly DemoStageResult[]> {
  return [
    await stageV17Protocol(ws, resolve),
    await stageV17Zk(ws, resolve),
    await stageV17Runtime(ws, resolve),
    await stageV17Contract(ws, resolve),
    await stageV17Mesh(ws, resolve),
  ];
}
