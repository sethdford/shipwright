import { describe, expect, it } from "bun:test";
import { NATIVE_BUILD_MS } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { memoryKeyring } from "../../../testing/memory-keyring";
import { DEMO_HELP_TEXT } from "../domain/demo";
import { runDemo } from "./demo";

function createDemoMockWorkspace(): WorkspaceStore {
  const files = new Map<string, string>([["/pkg/src/cli.ts", ""]]);
  return {
    home: "/tmp/demo-home",
    cwd: "/tmp/demo-cwd",
    packageRoot: "/pkg",
    env: {},
    receiptKeys: memoryKeyring(),
    runEvents: async () => [],
    appendText: async () => {},
    async readText(p) {
      return files.get(p) ?? null;
    },
    async writeText(p, c) {
      files.set(p, c);
    },
    async exists(p) {
      return files.has(p);
    },
    async listDir() {
      return [];
    },
    async remove(p) {
      files.delete(p);
    },
    async run(argv) {
      const cmd = argv[2] ?? "";
      if (cmd === "prove" && argv[3] === "--json") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ solver: "z3", verdict: "proved", proved: 6 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv.includes("--cve")) {
        return {
          exitCode: 2,
          stdout: JSON.stringify({ passed: false, exploitsFound: 1 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "agent-card") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ protocolVersion: "1.0.0" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "mcp-server") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ protocol: "mcp-2025-03-26", tools: ["a", "b", "c", "d", "e"] }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "dual-kernel") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ PASS: true, total: 15, tp: 9, tn: 6, fp: 0, fn: 0 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "lean") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            audit: { theoremsAudited: 25, constructiveTheorems: 8 },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "bitvec") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            guardedAllSafe: true,
            bitBlastLrat: { verified: true, stepsChecked: 28 },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "binary") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ passed: true, selfTest: { total: 7 } }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "tcb") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            executedUnderSeccompSandbox: true,
            attestation: { attested: true },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected", timedOut: false };
    },
  };
}

describe("runDemo", () => {
  it("runs all 12 stages and emits valid JSON report", async () => {
    const out: string[] = [];
    const code = await runDemo(["--json"], createDemoMockWorkspace(), {
      out: (t) => out.push(t),
      err: () => {},
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("")) as {
      passed: boolean;
      passedCount: number;
      totalCount: number;
    };
    expect(parsed.passed).toBe(true);
    expect(parsed.passedCount).toBe(12);
    expect(parsed.totalCount).toBe(12);
    // The help lists every stage, and the docs take their count from it (tools/docs/facts.ts).
    expect(DEMO_HELP_TEXT.match(/^ *\d+\. /gm)).toHaveLength(12);
  });

  it("gives a stage that may build a Rust program more time than the build", async () => {
    const ws = createDemoMockWorkspace();
    const limits = new Map<string, number>();
    const run: WorkspaceStore["run"] = (argv, opts) => {
      limits.set(argv[3] ?? "", opts?.timeoutMs ?? 0);
      return ws.run(argv, opts);
    };
    await runDemo(["--json"], { ...ws, run }, { out: () => {}, err: () => {} });
    for (const command of ["dual-kernel", "binary", "tcb"]) {
      expect(limits.get(command)).toBeGreaterThan(NATIVE_BUILD_MS);
    }
  });

  it("says that a stage was stopped, instead of showing counts that nobody made", async () => {
    const ws = createDemoMockWorkspace();
    const run: WorkspaceStore["run"] = async (argv, opts) =>
      argv[3] === "dual-kernel"
        ? { exitCode: 143, stdout: "", stderr: "", timedOut: true }
        : ws.run(argv, opts);
    const out: string[] = [];
    const code = await runDemo([], { ...ws, run }, { out: (t) => out.push(t), err: () => {} });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("stopped: it took too long");
  });

  it("does not fail for a program that is not installed, but does for one that is broken", async () => {
    const ws = createDemoMockWorkspace();
    const demo = async (version: { exitCode: number }) => {
      const run: WorkspaceStore["run"] = async (argv, opts) => {
        const failed = { stdout: "{}", stderr: "", timedOut: false };
        if (argv[0] === "lean") return { ...failed, ...version };
        return argv[3] === "lean" ? { ...failed, exitCode: 1 } : ws.run(argv, opts);
      };
      const out: string[] = [];
      const io = { out: (t: string) => out.push(t), err: () => {} };
      return { code: await runDemo([], { ...ws, run }, io), text: out.join("\n") };
    };
    const absent = await demo({ exitCode: 127 });
    expect(absent.code).toBe(0);
    expect(absent.text).toContain("not run: Lean 4 is not installed");
    expect((await demo({ exitCode: 0 })).code).toBe(1);
  });
});
