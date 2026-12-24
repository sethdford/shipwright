import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateV13ToV15Cards, renderV13ToV15Cards } from "./frontier-v15";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Dashboard Frontier Studio v13–v15 cards", () => {
  it("renders v15, v14, and v13 shells and hydrates live telemetry from /api/frontier/v13..v15", async () => {
    const root = document.createElement("div");
    root.innerHTML = renderV13ToV15Cards();
    expect(root.querySelector("[data-autonomy-v15]")).toBeTruthy();
    expect(root.querySelector("[data-autonomy-v14]")).toBeTruthy();
    expect(root.querySelector("[data-autonomy-v13]")).toBeTruthy();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/frontier/v15") {
          return new Response(
            JSON.stringify({
              version: "15.0.0",
              totalEngines: 3,
              telemetry: {
                lean4CicBridgesVerified: 2,
                lean4CicTheoremsRechecked: 16,
                cetBinariesAudited: 2,
                hermeticSandboxesVerified: 2,
                machineReceiptsSigned: 1,
                lastReceiptDigest: "a".repeat(64),
                lastReceiptVerifiedOnDisk: true,
                lastUpdatedAt: "2026-12-20T10:00:00Z",
              },
              engines: [{ name: "Closed-Loop Lean 4 -> Rust CIC", command: "shipwright prove dual-kernel --lean4-bridge", status: "available", detail: "8 theorems" }],
            }),
          );
        }
        if (url === "/api/frontier/v14") {
          return new Response(
            JSON.stringify({
              version: "15.0.0",
              totalEngines: 6,
              telemetry: { cicProofsChecked: 3, leanTheoremsProved: 25, leanKernelRuns: 1, bitvecProofsCertified: 5, lratCertsSynthesized: 1, elfBinariesVerified: 2, seccompBpfProved: 1, nativeTcbChecks: 1 },
              engines: [{ name: "Lean 4 TCB", command: "shipwright prove lean", status: "available", detail: "25/25" }],
            }),
          );
        }
        return new Response(
          JSON.stringify({
            version: "15.0.0",
            totalEngines: 6,
            telemetry: { specLocksVerified: 7, liveGateMutationsKilled: 10, statementProbesRun: 4, lratProofsVerified: 2, droBoundsCertified: 3 },
            engines: [{ name: "Honesty Lock", command: "shipwright guard lock", status: "available", detail: "L1/L5/L6" }],
          }),
        );
      }),
    );

    hydrateV13ToV15Cards(root);
    await new Promise((r) => setTimeout(r, 20));
    expect(root.querySelector("#v15-verdict-badge")?.textContent).toBe("v15.0.0 · 3 commands · last used 2026-12-20");
    expect(root.querySelector("#v15-telemetry-bar")?.textContent).toContain("file on disk");
    expect(root.querySelector("#v15-engines-grid")?.textContent).toContain("Closed-Loop Lean 4");
    expect(root.querySelector("#v14-verdict-badge")?.textContent).toBe("v15.0.0 · 6 commands · not used yet");
    // The names that /api/frontier/v13 answers with.
    expect(root.querySelector("#v13-telemetry-bar")?.textContent).toBe(
      "Honesty Locks: 7 · Gate Mutants Killed: 10 · Z3 Probes: 4 · LRAT Verified: 2 · DRO Certified: 3",
    );
    expect(root.querySelector("#v13-verdict-badge")?.textContent).toBe("v15.0.0 · 6 commands · not used yet");
  });
});
