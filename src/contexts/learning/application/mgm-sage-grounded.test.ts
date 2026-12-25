import { describe, expect, test } from "bun:test";
import type { FileReader, ProcessResult, WorkspaceStore } from "../../../shared/kernel/ports";
import { ok } from "../../../shared/kernel/result";
import { inferBackboneFamily, type PersistedMgmArchive, runEvolveHarness } from "./evolve-harness";
import { type PersistedSelfPlayState, runSelfPlay } from "./self-play";

function createMemoryWorkspace(home: string): {
  readonly ws: WorkspaceStore;
  readonly store: Map<string, string>;
} {
  const store = new Map<string, string>();
  const ws: WorkspaceStore = {
    home,
    cwd: home,
    env: { HOME: home },
    runEvents: async () => [],
    appendText: async () => {},
    readText: async (p) => store.get(p) ?? null,
    writeText: async (p, content) => {
      store.set(p, content);
    },
    exists: async (p) => store.has(p),
    listDir: async () => [],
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
  return { ws, store };
}

function makeFileReader(map: Record<string, string>): FileReader {
  return {
    readText: async (p) => ok(map[p] ?? "[]"),
  };
}

describe("Grounded MGM evolution & SAGE self-play persistence", () => {
  test("infers real model provider families without fabricating unknown labels", () => {
    expect(inferBackboneFamily("sonnet")).toBe("claude");
    expect(inferBackboneFamily("gemini-2.5-pro")).toBe("gemini");
    expect(inferBackboneFamily("gpt-5")).toBe("openai");
    expect(inferBackboneFamily("qwen2.5-coder")).toBe("local");
    expect(inferBackboneFamily("mystery-variant")).toBe("unknown");
  });

  test("MGM fails closed on single-family runs and persists advancing archive generations", async () => {
    const { ws, store } = createMemoryWorkspace("/tmp/fake-mgm-home");
    const singleFamilyEvents = JSON.stringify([
      { runId: "r1", variant: "v1", model: "sonnet", passed: true },
      { runId: "r2", variant: "v1", model: "sonnet", passed: false, failureClass: "spec_drift" },
    ]);
    const out1: string[] = [];
    const code1 = await runEvolveHarness(
      ["--mode", "mgm", "--events", "/events.json", "--require-promotion", "--json"],
      { files: makeFileReader({ "/events.json": singleFamilyEvents }), workspace: ws },
      { out: (l) => out1.push(l), err: () => {} },
    );
    expect(code1).toBe(2);
    const rep1 = JSON.parse(out1.join("\n"));
    expect(rep1.promotedGenomeId).toBeNull();
    expect(rep1.transferGate.transferred).toBe(false);
    expect(rep1.transferGate.familiesTested).toEqual(["claude"]);

    const persisted1 = JSON.parse(
      store.get("/tmp/fake-mgm-home/.shipwright/mgm-archive.json") ?? "{}",
    ) as PersistedMgmArchive;
    expect(persisted1.generation).toBeGreaterThanOrEqual(2);

    const multiFamilyEvents = JSON.stringify([
      { runId: "r3", variant: "v1", model: "sonnet", passed: true },
      { runId: "r4", variant: "v1", model: "sonnet", passed: true },
      { runId: "r5", variant: "v2", model: "gemini-2.5-pro", passed: true },
      { runId: "r6", variant: "v2", model: "gemini-2.5-pro", passed: true },
    ]);
    const out2: string[] = [];
    const code2 = await runEvolveHarness(
      ["--mode", "mgm", "--events", "/events2.json", "--require-promotion", "--json"],
      { files: makeFileReader({ "/events2.json": multiFamilyEvents }), workspace: ws },
      { out: (l) => out2.push(l), err: () => {} },
    );
    expect(code2).toBe(0);
    const rep2 = JSON.parse(out2.join("\n"));
    expect(rep2.transferGate.transferred).toBe(true);
    expect(rep2.transferGate.familiesTested).toEqual(["claude", "gemini"]);
    expect(rep2.promotedGenomeId).toBeTruthy();

    const persisted2 = JSON.parse(
      store.get("/tmp/fake-mgm-home/.shipwright/mgm-archive.json") ?? "{}",
    ) as PersistedMgmArchive;
    expect(persisted2.generation).toBeGreaterThan(persisted1.generation);
  });

  test("SAGE self-play accumulates real curriculum state across sessions", async () => {
    const { ws, store } = createMemoryWorkspace("/tmp/fake-sage-home");
    const out: string[] = [];
    const code = await runSelfPlay(
      ["run", "--domain", "governance", "--rounds", "3", "--json"],
      {
        workspace: ws,
        evaluate: (ch) => ({
          evidenceKind: "refineact",
          solverSummary: `checked ${ch.failureSignature}`,
          passed: true,
          criticReason: "verified by RefineAct",
        }),
      },
      { out: (l) => out.push(l), err: () => {} },
    );
    expect(code).toBe(0);
    const saved = JSON.parse(
      store.get("/tmp/fake-sage-home/.shipwright/self-play-state.json") ?? "{}",
    ) as PersistedSelfPlayState;
    expect(saved.totalSessions).toBe(1);
    expect(saved.totalRounds).toBe(3);
    expect(saved.overallPassRatePct).toBe(100);
    expect(saved.byDomain.governance?.difficulty).toBeGreaterThan(5);
  });
});
