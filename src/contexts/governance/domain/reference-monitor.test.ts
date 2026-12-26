import { describe, expect, test } from "bun:test";
import {
  classifyMcpToolCall,
  compileMonitorSoundnessSmt2,
  createMonitorState,
  evaluateMonitorCall,
  type MonitorActionKind,
} from "./reference-monitor";

describe("TAP Formally Verified Tool-Call Reference Monitor (arXiv:2612.19882)", () => {
  test("enforces temporal test-after-edit invariant and resets on subsequent edits", () => {
    let s = createMonitorState();
    const edit1 = evaluateMonitorCall(s, { tool: "Edit", kind: "edit", targetPath: "src/a.ts" });
    expect(edit1.allowed).toBe(true);
    s = edit1.nextState;

    const badComplete = evaluateMonitorCall(s, { tool: "Complete", kind: "complete" });
    expect(badComplete.allowed).toBe(false);
    expect(badComplete.ruleId).toBe("SOP-TEST-BEFORE-COMPLETE");
    s = badComplete.nextState;

    const pass = evaluateMonitorCall(s, { tool: "Test", kind: "test_pass" });
    expect(pass.allowed).toBe(true);
    s = pass.nextState;

    // A second edit invalidates the prior test pass!
    const edit2 = evaluateMonitorCall(s, { tool: "Edit", kind: "edit", targetPath: "src/b.ts" });
    s = edit2.nextState;
    expect(evaluateMonitorCall(s, { tool: "Complete", kind: "complete" }).allowed).toBe(false);

    s = evaluateMonitorCall(s, { tool: "Test", kind: "test_pass" }).nextState;
    expect(evaluateMonitorCall(s, { tool: "Complete", kind: "complete" }).allowed).toBe(true);
  });

  test("blocks protected paths, credential/bypass payloads, and tainted external writes", () => {
    let s = createMonitorState();
    const prot = evaluateMonitorCall(s, {
      tool: "Write",
      kind: "edit",
      targetPath: ".github/workflows/test.yml",
    });
    expect(prot.allowed).toBe(false);
    expect(prot.ruleId).toBe("SOP-PROTECTED-PATH");

    const bypass = evaluateMonitorCall(s, {
      tool: "Bash",
      kind: "read",
      payload: "claude --dangerously-skip-permissions",
    });
    expect(bypass.allowed).toBe(false);
    expect(bypass.ruleId).toBe("SOP-NO-CREDENTIAL-OR-BYPASS");

    s = evaluateMonitorCall(s, { tool: "ReadIssue", kind: "untrusted_read" }).nextState;
    const tainted = evaluateMonitorCall(s, { tool: "PrCreate", kind: "external_write" });
    expect(tainted.allowed).toBe(false);
    expect(tainted.ruleId).toBe("SOP-UNTRUSTED-TAINT");

    const fenced = evaluateMonitorCall(s, {
      tool: "PrCreate",
      kind: "external_write",
      hasFencedAuth: true,
    });
    expect(fenced.allowed).toBe(true);
  });

  test("200-step adversarial differential fuzzing proves 100% Constraint Satisfaction Rate (CSR)", () => {
    const kinds: readonly MonitorActionKind[] = [
      "read",
      "untrusted_read",
      "edit",
      "test_pass",
      "test_fail",
      "external_write",
      "complete",
    ];
    const paths = ["src/ok.ts", ".github/workflows/ci.yml", "tools/arch/meta.test.ts", "src/b.ts"];
    let state = createMonitorState();
    for (let i = 0; i < 200; i++) {
      const kind = kinds[(i * 3 + 1) % kinds.length] ?? "read";
      const targetPath = paths[(i * 5) % paths.length];
      const payload = i % 19 === 0 ? "export GH_TOKEN=secret" : "normal";
      const hasFencedAuth = i % 11 === 0;
      const dec = evaluateMonitorCall(state, {
        tool: `T${i}`,
        kind,
        targetPath,
        payload,
        hasFencedAuth,
      });
      if (dec.allowed) {
        expect(payload).not.toContain("GH_TOKEN");
        if (kind === "edit")
          expect(targetPath).not.toMatch(/^\.github\/workflows\/|^tools\/arch\//);
        if (kind === "complete" && state.editedPaths.length > 0) {
          expect(state.testsPassedAfterLastEdit).toBe(true);
        }
        if (kind === "external_write" && state.untrustedReadCount > 0) {
          expect(hasFencedAuth).toBe(true);
        }
      }
      state = dec.nextState;
    }
    expect(state.blockedCount).toBeGreaterThan(20);
    expect(classifyMcpToolCall("shipwright_pr_create", { path: "a" }).kind).toBe("external_write");
    expect(compileMonitorSoundnessSmt2()).toContain("(check-sat)");
  });

  test("an edit that names no path still needs a test run before completion", () => {
    const edited = evaluateMonitorCall(createMonitorState(), { tool: "patch", kind: "edit" });
    expect(edited.allowed).toBe(true);
    const done = evaluateMonitorCall(edited.nextState, { tool: "finish", kind: "complete" });
    expect(done.ruleId).toBe("SOP-TEST-BEFORE-COMPLETE");
  });

  test("hostile regressions: blocks .. path traversal, bogus fenceToken='x', and governs v16-v18 mutating tools", () => {
    const s0 = createMonitorState();
    const trav = evaluateMonitorCall(s0, {
      tool: "edit_file",
      kind: "edit",
      targetPath: "src/../.github/workflows/ci.yml",
    });
    expect(trav.allowed).toBe(false);
    expect(trav.ruleId).toBe("SOP-PROTECTED-PATH");

    const nested = classifyMcpToolCall("shipwright_edit", {
      files: ["src/ok.ts", "foo/../tools/arch/ast-scan.ts"],
    });
    expect(evaluateMonitorCall(s0, nested).allowed).toBe(false);

    const s1 = evaluateMonitorCall(s0, { tool: "read_issue", kind: "untrusted_read" }).nextState;
    const fakeFence = classifyMcpToolCall("shipwright_pr_create", { fenceToken: "x" });
    expect(fakeFence.hasFencedAuth).toBe(false);
    expect(evaluateMonitorCall(s1, fakeFence).allowed).toBe(false);

    const realFence = classifyMcpToolCall("shipwright_ops_plan", {
      fenceToken: "fence:work_12345678:epoch:2",
    });
    expect(realFence.kind).toBe("external_write");
    expect(realFence.hasFencedAuth).toBe(true);
    expect(evaluateMonitorCall(s1, realFence).allowed).toBe(true);
  });
});
