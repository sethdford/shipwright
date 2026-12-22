/**
 * Shipwright v16.0 Demo Stages (29–34) — executes all 6 live Enterprise Domain Packs
 * (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`) with real Z3, real SQLite
 * Durability F10 fencing, real Rust ELF64/seccomp binaries, and offline WOTS-SHA256-w16 verification.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { DemoStageResult } from "../domain/demo";

type ResolveArgv = (ws: WorkspaceStore, subArgs: readonly string[]) => Promise<readonly string[]>;

async function timed(
  id: string,
  title: string,
  fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  const { passed, detail } = await fn();
  return { id, title, passed, durationMs: Math.max(1, Date.now() - start), detail };
}

function parseJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function stageV16Ops(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed("v16-ops", "v16.0 Pack 1: Autonomous Ops/AIOps (Z3 + F10 Fence)", async () => {
    const res = await ws.run(await resolve(ws, ["ops", "demo", "--json"]), { timeoutMs: 25_000 });
    const d = parseJson(res.stdout);
    const sp = (d.safeProof ?? {}) as Record<string, unknown>;
    const ok =
      res.exitCode === 0 && d.passed === true && sp.proved === true && d.breachCaught === true;
    return {
      passed: ok,
      detail: `safeProved=${String(sp.proved)} breachCaught=${String(d.breachCaught)}`,
    };
  });
}

export async function stageV16Data(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed("v16-data", "v16.0 Pack 2: Verified Data Pipelines (Z3 PII IFC + F10)", async () => {
    const res = await ws.run(await resolve(ws, ["data", "demo", "--json"]), { timeoutMs: 25_000 });
    const d = parseJson(res.stdout);
    const ok = res.exitCode === 0 && d.passed === true && d.piiIfcProved === true;
    return {
      passed: ok,
      detail: `piiIfc=${String(d.piiIfcProved)} leakCaught=${String(d.piiLeakCaught)} invariants=${String(d.invariantsProved)}`,
    };
  });
}

export async function stageV16Iac(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed("v16-iac", "v16.0 Pack 3: IaC Policy & Cloud FinOps Z3 Prover", async () => {
    const res = await ws.run(await resolve(ws, ["iac", "demo", "--json"]), { timeoutMs: 25_000 });
    const d = parseJson(res.stdout);
    const ok = res.exitCode === 0 && d.passed === true && d.iacPolicyProved === true;
    return {
      passed: ok,
      detail: `policy=${String(d.iacPolicyProved)} hostileCaught=${String(d.hostileIacCaught)} finops=${String(d.finopsRightSizingProved)}`,
    };
  });
}

export async function stageV16SupplyChain(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v16-supply",
    "v16.0 Pack 4: Zero-Trust Supply-Chain & WOTS Attestation",
    async () => {
      const res = await ws.run(await resolve(ws, ["supply-chain", "demo", "--json"]), {
        timeoutMs: 30_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.wotsReceiptVerified === true;
      return {
        passed: ok,
        detail: `elf=${String(d.elfHardened)} hermetic=${String(d.hermeticSandboxProved)} wots=${String(d.wotsReceiptVerified)}`,
      };
    },
  );
}

export async function stageV16Migrate(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed(
    "v16-migrate",
    "v16.0 Pack 5: Zero-Downtime DB Migrations (SQLite + Z3 + F10)",
    async () => {
      const res = await ws.run(await resolve(ws, ["migrate", "demo", "--json"]), {
        timeoutMs: 25_000,
      });
      const d = parseJson(res.stdout);
      const ok = res.exitCode === 0 && d.passed === true && d.dualVersionSqliteOk === true;
      return {
        passed: ok,
        detail: `dualSqlite=${String(d.dualVersionSqliteOk)} expand=${String(d.expandContractProved)} unsafeCaught=${String(d.unsafeLockCaught)}`,
      };
    },
  );
}

export async function stageV16Comply(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timed("v16-comply", "v16.0 Pack 6: MLOps Gate & SOC2/ISO/HIPAA WOTS Bundle", async () => {
    const res = await ws.run(await resolve(ws, ["comply", "demo", "--json"]), {
      timeoutMs: 25_000,
    });
    const d = parseJson(res.stdout);
    const ok = res.exitCode === 0 && d.passed === true && d.wotsBundleVerified === true;
    return {
      passed: ok,
      detail: `mlGate=${String(d.mlGateApproved)} ledger=${String(d.ledgerConservationProved)} controls=${String(d.controlsVerified ?? 0)}`,
    };
  });
}
