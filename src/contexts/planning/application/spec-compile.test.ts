import { describe, expect, it } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runSpecCompile } from "./spec-compile";

function createSpecWorkspace(files: Record<string, string>, z3Stdout: string): WorkspaceStore {
  const store = new Map<string, string>(Object.entries(files));
  return {
    home: "/tmp/spec-home",
    cwd: "/tmp/spec-cwd",
    env: {},
    runEvents: async () => [],
    appendText: async () => {},
    async readText(p) {
      return store.get(p) ?? null;
    },
    async writeText(p, c) {
      store.set(p, c);
    },
    async exists(p) {
      return store.has(p);
    },
    async listDir() {
      return [];
    },
    async remove(p) {
      store.delete(p);
    },
    async run() {
      return { exitCode: 0, stdout: z3Stdout, stderr: "", timedOut: false };
    },
  };
}

describe("runSpecCompile (v7.0 Pillar 1)", () => {
  it("returns exit 0 and writes compiled JSON when Z3 proves spec satisfiable", async () => {
    const ws = createSpecWorkspace(
      {
        "spec.md":
          "- retries must be at least 1\n- retries must be at most 5\n- Must validate auth token",
      },
      "sat\n",
    );
    const out: string[] = [];
    const code = await runSpecCompile(
      ["compile", "--file", "spec.md", "--out", "spec.json", "--json"],
      ws,
      { out: (t) => out.push(t), err: () => {} },
    );
    expect(code).toBe(0);
    const report = JSON.parse(out.join("")) as { satisfiable: boolean; requirementCount: number };
    expect(report.satisfiable).toBe(true);
    expect(report.requirementCount).toBe(3);
    expect(await ws.exists("spec.json")).toBe(true);
  });

  it("returns exit 2 with contradicting REQ IDs when Z3 returns unsat core", async () => {
    const ws = createSpecWorkspace(
      { "bad.md": "- timeout_ms must be at least 5000\n- timeout_ms must be at most 1000" },
      "unsat\n(REQ-001 REQ-002)\n",
    );
    const out: string[] = [];
    const code = await runSpecCompile(["check", "--file", "bad.md", "--json"], ws, {
      out: (t) => out.push(t),
      err: () => {},
    });
    expect(code).toBe(2);
    const report = JSON.parse(out.join("")) as {
      satisfiable: boolean;
      contradictingReqIds: string[];
    };
    expect(report.satisfiable).toBe(false);
    expect(report.contradictingReqIds).toEqual(["REQ-001", "REQ-002"]);
  });
});
