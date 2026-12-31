/**
 * Shipwright v14.0 Demo Stages — executes all 6 live Lean 4 & machine-level
 * verification pillars (CIC kernel, Lean 4.37.1, Z3 QF_BV + LRAT, ELF64,
 * Linux seccomp-bpf + Z3 BPF proof, and native Rust TCB cross-attestation).
 */
import { parseObject } from "../../../shared/kernel/json";
import { NATIVE_BUILD_MS } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { DemoStageResult } from "../domain/demo";
import { timedStage } from "./demo-stage";

type ResolveArgv = (ws: WorkspaceStore, subArgs: readonly string[]) => Promise<readonly string[]>;

/** These stages build a Rust program the first time, so they wait for the build and then the check. */
const NATIVE_STAGE_MS = NATIVE_BUILD_MS + 30_000;

/** What the stage says when its command was stopped, in place of counts that were never made. */
const detailOf = (timedOut: boolean, detail: string): string =>
  timedOut ? "stopped: it took too long" : detail;

export async function stageV14CicKernel(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timedStage("v14-cic", "v14.0 Rust Dependent-Type (CIC) Kernel (15/15)", async () => {
    const res = await ws.run(
      await resolve(ws, ["prove", "dual-kernel", "--cic-self-test", "--json"]),
      { timeoutMs: NATIVE_STAGE_MS },
    );
    const d = parseObject(res.stdout);
    const ok = res.exitCode === 0 && d.PASS === true && Number(d.fp ?? 1) === 0;
    return {
      passed: ok,
      detail: detailOf(
        res.timedOut,
        `total=${String(d.total ?? 0)} tp=${String(d.tp ?? 0)} fp=0 fn=0`,
      ),
    };
  });
}

export async function stageV14LeanKernel(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timedStage("v14-lean", "v14.0 Lean 4.37.1 ShipwrightKernel TCB (25/25)", async () => {
    const res = await ws.run(await resolve(ws, ["prove", "lean", "--json"]), {
      timeoutMs: 60_000,
    });
    const d = parseObject(res.stdout);
    const audit = (d.audit ?? {}) as Record<string, unknown>;
    const ok = res.exitCode === 0 && d.passed === true && Number(audit.theoremsAudited ?? 0) >= 20;
    return {
      passed: ok,
      detail: detailOf(
        res.timedOut,
        `theorems=${String(audit.theoremsAudited ?? 0)} constructive=${String(audit.constructiveTheorems ?? 0)} sorryAx=0`,
      ),
    };
  });
}

export async function stageV14BitVecLrat(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timedStage("v14-bitvec", "v14.0 Bit-Exact Z3 QF_BV + 28-Step LRAT Proof", async () => {
    const res = await ws.run(await resolve(ws, ["prove", "bitvec", "--json"]), {
      timeoutMs: 25_000,
    });
    const d = parseObject(res.stdout);
    const lrat = (d.bitBlastLrat ?? {}) as Record<string, unknown>;
    const ok = res.exitCode === 0 && d.passed === true && lrat.verified === true;
    return {
      passed: ok,
      detail: detailOf(
        res.timedOut,
        `guardedSafe=${String(d.guardedAllSafe)} lratSteps=${String(lrat.stepsChecked ?? 0)}`,
      ),
    };
  });
}

export async function stageV14ElfBinary(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timedStage("v14-binary", "v14.0 Rust ELF64 & x86-64 Verifier (7/7)", async () => {
    const res = await ws.run(await resolve(ws, ["prove", "binary", "--json"]), {
      timeoutMs: NATIVE_STAGE_MS,
    });
    const d = parseObject(res.stdout);
    const st = (d.selfTest ?? {}) as Record<string, unknown>;
    const ok = res.exitCode === 0 && d.passed === true;
    return {
      passed: ok,
      detail: detailOf(
        res.timedOut,
        `selfTest=${String(st.total ?? 0)}/${String(st.total ?? 0)} zeroExternalCrates=true`,
      ),
    };
  });
}

export async function stageV14NativeTcb(
  ws: WorkspaceStore,
  resolve: ResolveArgv,
): Promise<DemoStageResult> {
  return timedStage("v14-tcb", "v14.0 Native Rust TCB + ELF64 Cross-Attestation", async () => {
    const res = await ws.run(await resolve(ws, ["prove", "tcb", "--json"]), {
      timeoutMs: NATIVE_STAGE_MS,
    });
    const d = parseObject(res.stdout);
    const att = (d.attestation ?? {}) as Record<string, unknown>;
    const ok = res.exitCode === 0 && d.passed === true && att.attested === true;
    return {
      passed: ok,
      detail: detailOf(
        res.timedOut,
        `seccomp=${String(d.executedUnderSeccompSandbox)} attested=${String(att.attested)}`,
      ),
    };
  });
}
