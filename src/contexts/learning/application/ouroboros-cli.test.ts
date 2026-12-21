import { describe, expect, test } from "bun:test";
import type { ProcessResult, WorkspaceStore } from "../../../shared/kernel/ports";
import { runOuroborosCli } from "./ouroboros-cli";

function createFakeWorkspace(files: Record<string, string>): {
  ws: WorkspaceStore;
  written: Record<string, string>;
} {
  const store = new Map<string, string>(Object.entries(files));
  const written: Record<string, string> = {};
  const ws: WorkspaceStore = {
    home: "/fake/home",
    cwd: "/fake/repo",
    env: { HOME: "/fake/home" },
    readText: async (p) => store.get(p) ?? null,
    writeText: async (p, c) => {
      store.set(p, c);
      written[p] = c;
    },
    exists: async (p) => store.has(p),
    listDir: async (dir) => {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      return [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .filter((rel) => !rel.includes("/"));
    },
    remove: async (p) => {
      store.delete(p);
    },
    run: async (): Promise<ProcessResult> => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
    }),
  };
  return { ws, written };
}

const simpleHash = (text: string): string => `h:${text.length}:${text.slice(0, 12)}`;

describe("Ouroboros CLI — Real Ledger, CVDP Audit, Ratchet & SHA-256 Kernel Lock E2E", () => {
  test("mines real ledger directory, runs CVDP audit + ratchet + kernel lock, emits plan and telemetry", async () => {
    const kernelContent = "export const KERNEL = true;";
    const ledgerJsonl = [
      JSON.stringify({ runId: "r1", outcome: "fail", error: "max_turns budget starvation" }),
      JSON.stringify({ runId: "r2", outcome: "fail", error: "turn budget timeout" }),
      JSON.stringify({ runId: "r3", outcome: "fail", error: "budget starvation on refactor" }),
      JSON.stringify({
        runId: "r4",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../../governance/domain/reference-monitor.ts",
      }),
      JSON.stringify({
        runId: "r5",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../../governance/domain/reference-monitor.ts",
      }),
      JSON.stringify({
        runId: "r6",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../../governance/domain/reference-monitor.ts",
      }),
    ].join("\n");

    const { ws, written } = createFakeWorkspace({
      "/fake/ledger/runs.jsonl": ledgerJsonl,
      "/fake/tests/sound.test.ts": "expect(add(1,2)).toBe(3);",
      "/fake/ratchet.json": JSON.stringify({ accepted: true, passRateDelta: 0.12 }),
      "/fake/repo/src/contexts/governance/domain/reference-monitor.ts": kernelContent,
      "/fake/kernel-lock.json": JSON.stringify({
        "src/contexts/governance/domain/reference-monitor.ts": simpleHash(kernelContent),
      }),
    });

    const lines: string[] = [];
    const code = await runOuroborosCli(
      [
        "--ledger",
        "/fake/ledger",
        "--verifier-files",
        "/fake/tests/sound.test.ts",
        "--ratchet-file",
        "/fake/ratchet.json",
        "--kernel-lock",
        "/fake/kernel-lock.json",
        "--out",
        "/fake/plan.json",
        "--json",
      ],
      { out: (l) => lines.push(l), err: (l) => lines.push(`ERR:${l}`) },
      {
        ws,
        sha256Hex: simpleHash,
        auditVerifiers: (files) => ({
          sound: files.every((f) => f.content.includes("expect(")),
          soundnessScore: 100,
          defectCount: 0,
        }),
      },
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(lines.join("\n"));
    expect(parsed.kernelIntact).toBe(true);
    expect(parsed.promotedCount).toBe(1);
    expect(parsed.kernelBlockedCount).toBe(1);
    expect(parsed.cvdpAudit.sound).toBe(true);
    expect(written["/fake/plan.json"]).toBeDefined();
    const telemetry = JSON.parse(written["/fake/home/.shipwright/v12-telemetry.json"] ?? "{}");
    expect(telemetry.ouroborosCycles).toBe(1);
    expect(telemetry.ouroborosPromoted).toBe(1);
    expect(telemetry.ouroborosKernelBlocked).toBe(1);
  });

  test("ADVERSARIAL: exits 2 and halts ALL promotions when kernel lock hash is tampered", async () => {
    const { ws } = createFakeWorkspace({
      "/fake/ledger/runs.jsonl": [
        JSON.stringify({ runId: "r1", outcome: "fail", error: "budget starvation" }),
        JSON.stringify({ runId: "r2", outcome: "fail", error: "budget starvation" }),
        JSON.stringify({ runId: "r3", outcome: "fail", error: "budget starvation" }),
      ].join("\n"),
      "/fake/ratchet.json": JSON.stringify({ accepted: true, passRateDelta: 0.2 }),
      "/fake/repo/src/contexts/governance/domain/reference-monitor.ts": "TAMPERED_CONTENT",
      "/fake/kernel-lock.json": JSON.stringify({
        "src/contexts/governance/domain/reference-monitor.ts": simpleHash("ORIGINAL_CONTENT"),
      }),
    });

    const lines: string[] = [];
    const code = await runOuroborosCli(
      [
        "--ledger",
        "/fake/ledger",
        "--ratchet-file",
        "/fake/ratchet.json",
        "--kernel-lock",
        "/fake/kernel-lock.json",
        "--json",
      ],
      { out: (l) => lines.push(l), err: (l) => lines.push(l) },
      { ws, sha256Hex: simpleHash },
    );

    expect(code).toBe(2);
    const parsed = JSON.parse(lines.join("\n"));
    expect(parsed.kernelIntact).toBe(false);
    expect(parsed.promotedCount).toBe(0);
    expect(parsed.proposals[0].status).toBe("REJECTED_KERNEL_TAMPERED");
  });
});
