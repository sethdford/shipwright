/**
 * Shipwright v7.0 live demo stages (Pillars 1, 2, 5, 6) for `shipwright demo`.
 * Executes real CLI commands via `WorkspaceStore` (F2: zero direct I/O).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { DemoStageResult } from "../domain/demo";

export type CliResolver = (
  ws: WorkspaceStore,
  subArgs: readonly string[],
) => Promise<readonly string[]>;

async function timedStage(
  id: string,
  title: string,
  fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  const { passed, detail } = await fn();
  return { id, title, passed, durationMs: Math.max(1, Date.now() - start), detail };
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function stageSpecCompilerZ3(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timedStage("spec-z3", "v7 Spec Compiler (Z3 Unsat-Core Contradiction)", async () => {
    const p = `${ws.home}/.shipwright/demo-bad-spec.md`;
    await ws.writeText(
      p,
      "# Contradiction Demo\n- requests_per_min must be >= 200\n- requests_per_min must be <= 100\n",
    );
    try {
      const res = await ws.run(await resolveArgv(ws, ["spec", "check", "--file", p, "--json"]), {
        timeoutMs: 20_000,
      });
      const data = parseJsonSafe(res.stdout);
      const core = Array.isArray(data.contradictingReqIds) ? data.contradictingReqIds : [];
      const passed = res.exitCode === 2 && data.satisfiable === false && core.length >= 2;
      return {
        passed,
        detail: `solver=${String(data.solver ?? "?")} satisfiable=${String(data.satisfiable)} unsatCore=[${core.join(",")}]`,
      };
    } finally {
      await ws.remove(p);
    }
  });
}

export async function stageSatisfix100(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timedStage("satisfix", "v7 SatisFix 100% Requirement Traceability", async () => {
    const sp = `${ws.home}/.shipwright/demo-spec.json`;
    const ev = `${ws.home}/.shipwright/demo-ev.json`;
    await ws.writeText(
      sp,
      JSON.stringify({ requirements: [{ id: "REQ-001" }, { id: "REQ-002" }] }),
    );
    await ws.writeText(
      ev,
      JSON.stringify({
        bindings: [
          { reqId: "REQ-001", artifact: "rate.test.ts", kind: "unit_test", passed: true },
          { reqId: "REQ-002", artifact: "auth.test.ts", kind: "z3_theorem", passed: true },
        ],
      }),
    );
    try {
      const res = await ws.run(
        await resolveArgv(ws, ["satisfix", "verify", "--spec", sp, "--evidence", ev, "--json"]),
        { timeoutMs: 15_000 },
      );
      const data = parseJsonSafe(res.stdout);
      const passed = res.exitCode === 0 && data.verdict === "COMPLETE" && data.coveragePct === 100;
      return {
        passed,
        detail: `verdict=${String(data.verdict ?? "?")} coverage=${String(data.coveragePct ?? 0)}%`,
      };
    } finally {
      await ws.remove(sp);
      await ws.remove(ev);
    }
  });
}

export async function stagePccKernel(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timedStage("pcc", "v7 <250-LOC Proof-Carrying Merge Kernel (8/8 Gates)", async () => {
    const bp = `${ws.home}/.shipwright/demo-pcc.json`;
    await ws.run(await resolveArgv(ws, ["pcc", "init", "--demo", "--out", bp]), {
      timeoutMs: 15_000,
    });
    try {
      const res = await ws.run(await resolveArgv(ws, ["pcc", "verify", "--bundle", bp, "--json"]), {
        timeoutMs: 15_000,
      });
      const data = parseJsonSafe(res.stdout);
      const passed =
        res.exitCode === 0 &&
        data.verdict === "ALLOW_ZERO_HUMAN_MERGE" &&
        Number(data.passedCount ?? 0) === 8;
      return {
        passed,
        detail: `verdict=${String(data.verdict ?? "?")} gates=${String(data.passedCount ?? 0)}/${String(data.totalGates ?? 8)}`,
      };
    } finally {
      await ws.remove(bp);
    }
  });
}

const CANARY_OK_ARGS = [
  "canary",
  "evaluate",
  "--stage",
  "1",
  "--error-pct",
  "0.2",
  "--p99-ms",
  "85",
  "--samples",
  "300",
  "--json",
] as const;

const CANARY_BAD_ARGS = [
  "canary",
  "evaluate",
  "--stage",
  "10",
  "--error-pct",
  "4.5",
  "--p99-ms",
  "410",
  "--samples",
  "300",
  "--json",
] as const;

export async function stageProgressiveCanary(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timedStage("canary", "v7 Progressive Canary & Auto-Invariant Rollback", async () => {
    const okRes = await ws.run(await resolveArgv(ws, CANARY_OK_ARGS), { timeoutMs: 15_000 });
    const badRes = await ws.run(await resolveArgv(ws, CANARY_BAD_ARGS), { timeoutMs: 15_000 });
    const okData = parseJsonSafe(okRes.stdout);
    const badData = parseJsonSafe(badRes.stdout);
    const passed =
      okRes.exitCode === 0 &&
      okData.action === "advance" &&
      badRes.exitCode === 2 &&
      badData.action === "rollback_and_compile_invariant";
    return {
      passed,
      detail: `healthy=1%->${String(okData.nextStage ?? "?")}% | breach=${String(badData.action ?? "?")}`,
    };
  });
}
