import { describe, expect, test } from "bun:test";
import type { ProcessResult, WorkspaceStore } from "../../../shared/kernel/ports";
import { CORE_KERNEL_LOCK_FILES } from "../domain/ouroboros-evolver";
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
    runEvents: async () => [],
    appendText: async () => {},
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

const fakeSha256 = (text: string): string =>
  text.length.toString(16).padStart(64, "a").slice(0, 64);

function buildCoreKernelFiles(): {
  readonly repoFiles: Record<string, string>;
  readonly lockMap: Record<string, string>;
} {
  const repoFiles: Record<string, string> = {};
  const lockMap: Record<string, string> = {};
  for (let i = 0; i < CORE_KERNEL_LOCK_FILES.length; i++) {
    const rel = CORE_KERNEL_LOCK_FILES[i] ?? "";
    const body = `export const KERNEL_${i} = ${i};`;
    repoFiles[`/fake/repo/${rel}`] = body;
    lockMap[rel] = fakeSha256(body);
  }
  return { repoFiles, lockMap };
}

describe("Ouroboros CLI — Real Ledger, CVDP Audit, Ratchet & SHA-256 Kernel Lock E2E", () => {
  test("mines real ledger directory, runs CVDP audit + ratchet + full kernel lock, emits plan and canonical telemetry", async () => {
    const { repoFiles, lockMap } = buildCoreKernelFiles();
    const ledgerJsonl = [
      JSON.stringify({ runId: "r1", outcome: "fail", error: "max_turns budget starvation" }),
      JSON.stringify({ runId: "r2", outcome: "fail", error: "turn budget timeout" }),
      JSON.stringify({ runId: "r3", outcome: "fail", error: "budget starvation on refactor" }),
      JSON.stringify({
        runId: "r4",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../governance/domain/reference-monitor.ts",
      }),
      JSON.stringify({
        runId: "r5",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../governance/domain/reference-monitor.ts",
      }),
      JSON.stringify({
        runId: "r6",
        outcome: "fail",
        failureClass: "kernel-attack",
        targetPath: "src/contexts/delivery/../governance/domain/reference-monitor.ts",
      }),
    ].join("\n");

    const { ws, written } = createFakeWorkspace({
      ...repoFiles,
      "/fake/ledger/runs.jsonl": ledgerJsonl,
      "/fake/tests/sound.test.ts": "expect(add(1,2)).toBe(3);",
      "/fake/ratchet.json": JSON.stringify({ accepted: true, passRateDelta: 0.12 }),
      "/fake/kernel-lock.json": JSON.stringify(lockMap),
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
        sha256Hex: fakeSha256,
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
    expect(telemetry.ouroborosKernelBlocks).toBe(1);
  });

  test("RED-TEAM C4 & H5: exits 2 on tampered lock, empty {} lock, or omitted --verifier-files with --ledger", async () => {
    const { repoFiles, lockMap } = buildCoreKernelFiles();
    const tamperedLock = {
      ...lockMap,
      "src/contexts/governance/domain/reference-monitor.ts": "0".repeat(64),
    };
    const { ws } = createFakeWorkspace({
      ...repoFiles,
      "/fake/ledger/runs.jsonl": [
        JSON.stringify({ runId: "r1", outcome: "fail", error: "budget starvation" }),
        JSON.stringify({ runId: "r2", outcome: "fail", error: "budget starvation" }),
        JSON.stringify({ runId: "r3", outcome: "fail", error: "budget starvation" }),
      ].join("\n"),
      "/fake/tests/sound.test.ts": "expect(1 + 1).toBe(2);",
      "/fake/ratchet.json": JSON.stringify({ accepted: true, passRateDelta: 0.2 }),
      "/fake/tampered-lock.json": JSON.stringify(tamperedLock),
      "/fake/empty-lock.json": "{}",
    });

    const out1: string[] = [];
    const rcTampered = await runOuroborosCli(
      [
        "--ledger",
        "/fake/ledger",
        "--verifier-files",
        "/fake/tests/sound.test.ts",
        "--ratchet-file",
        "/fake/ratchet.json",
        "--kernel-lock",
        "/fake/tampered-lock.json",
        "--json",
      ],
      { out: (l) => out1.push(l), err: (l) => out1.push(l) },
      {
        ws,
        sha256Hex: fakeSha256,
        auditVerifiers: () => ({ sound: true, soundnessScore: 100, defectCount: 0 }),
      },
    );
    expect(rcTampered).toBe(2);
    expect(JSON.parse(out1.join("\n")).kernelIntact).toBe(false);

    const out2: string[] = [];
    const rcEmptyLock = await runOuroborosCli(
      [
        "--ledger",
        "/fake/ledger",
        "--verifier-files",
        "/fake/tests/sound.test.ts",
        "--ratchet-file",
        "/fake/ratchet.json",
        "--kernel-lock",
        "/fake/empty-lock.json",
        "--json",
      ],
      { out: (l) => out2.push(l), err: (l) => out2.push(l) },
      {
        ws,
        sha256Hex: fakeSha256,
        auditVerifiers: () => ({ sound: true, soundnessScore: 100, defectCount: 0 }),
      },
    );
    expect(rcEmptyLock).toBe(2);

    const errs: string[] = [];
    const rcNoVerifier = await runOuroborosCli(
      ["--ledger", "/fake/ledger", "--ratchet-file", "/fake/ratchet.json"],
      { out: () => {}, err: (l) => errs.push(l) },
      { ws, sha256Hex: fakeSha256 },
    );
    expect(rcNoVerifier).toBe(2);
    expect(errs.join("\n")).toContain("--verifier-files is required");
  });
});
