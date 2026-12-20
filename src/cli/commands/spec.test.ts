import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../../adapters/process/bun-process-runner";
import { FsWorkspaceStore } from "../../adapters/state/fs-workspace-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { specCommand } from "./spec";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

function makeSpecContext(
  testEnv: TestEnv,
  path = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/bin",
) {
  const io = captureIO();
  const procEnv: Record<string, string | undefined> = {
    HOME: testEnv.home,
    SHIPWRIGHT_STATE_DIR: testEnv.stateDir,
    PATH: path,
  };
  const ws = new FsWorkspaceStore(new BunProcessRunner(), procEnv, testEnv.root);
  return { io, ctx: commandContext(io, undefined, procEnv, undefined, { workspace: ws }) };
}

describe("shipwright spec live Z3 relational & FSM prover", () => {
  test("detects 3-variable relational contradiction with exact Z3 unsat core", async () => {
    env = await createTestEnv();
    const specFile = join(env.root, "refund-bad.md");
    writeFileSync(
      specFile,
      [
        "# Refund Policy",
        "- refund_amount <= order_total - prior_refunds",
        "- prior_refunds must be at least 10",
        "- refund_amount > order_total",
      ].join("\n"),
      "utf8",
    );
    const { io, ctx } = makeSpecContext(env);
    const rc = await specCommand.run(["check", "--file", specFile, "--json"], ctx);
    expect(rc).toBe(2);
    const report = JSON.parse(io.outLines.join("")) as {
      solver: string;
      satisfiable: boolean;
      constraintCount: number;
      contradictingReqIds: string[];
    };
    expect(report.solver).toBe("z3");
    expect(report.satisfiable).toBe(false);
    expect(report.constraintCount).toBe(3);
    expect(report.contradictingReqIds).toEqual(["REQ-001", "REQ-002", "REQ-003"]);
  });

  test("detects FSM state-transition contradiction with exact Z3 unsat core", async () => {
    env = await createTestEnv();
    const specFile = join(env.root, "fsm-bad.md");
    writeFileSync(
      specFile,
      [
        "# Order FSM",
        "- Order cannot transition from cancelled to shipped",
        "- Must allow transition from cancelled to shipped",
      ].join("\n"),
      "utf8",
    );
    const { io, ctx } = makeSpecContext(env);
    const rc = await specCommand.run(["check", "--file", specFile, "--json"], ctx);
    expect(rc).toBe(2);
    const report = JSON.parse(io.outLines.join("")) as {
      solver: string;
      satisfiable: boolean;
      contradictingReqIds: string[];
    };
    expect(report.solver).toBe("z3");
    expect(report.satisfiable).toBe(false);
    expect(report.contradictingReqIds).toEqual(["REQ-001", "REQ-002"]);
  });

  test("proves consistent relational + FSM spec satisfiable (exit 0)", async () => {
    env = await createTestEnv();
    const specFile = join(env.root, "valid.md");
    writeFileSync(
      specFile,
      [
        "# Valid Refund & Order Spec",
        "- refund_amount <= order_total - prior_refunds",
        "- Order cannot transition from cancelled to shipped",
        "- All refund endpoints must require HMAC auth token",
      ].join("\n"),
      "utf8",
    );
    const { io, ctx } = makeSpecContext(env);
    const rc = await specCommand.run(["check", "--file", specFile, "--json"], ctx);
    expect(rc).toBe(0);
    const report = JSON.parse(io.outLines.join("")) as {
      solver: string;
      satisfiable: boolean;
      constraintCount: number;
    };
    expect(report.solver).toBe("z3");
    expect(report.satisfiable).toBe(true);
    expect(report.constraintCount).toBe(2);
  });

  test("AutoSpec-Diff proves WEAKENED (exit 2 + Z3 counterexample), TIGHTENED (exit 0), and EQUIVALENT (exit 0)", async () => {
    env = await createTestEnv();
    const baseFile = join(env.root, "base.md");
    const weakFile = join(env.root, "weak.md");
    const tightFile = join(env.root, "tight.md");
    const eqFile = join(env.root, "eq.md");
    writeFileSync(baseFile, "- requests_per_min <= 100\n- Must validate auth token\n", "utf8");
    writeFileSync(weakFile, "- requests_per_min <= 500\n- Must validate auth token\n", "utf8");
    writeFileSync(tightFile, "- requests_per_min <= 50\n- Must validate auth token\n", "utf8");
    writeFileSync(
      eqFile,
      "- requests_per_min must be at most 100\n- Must validate auth token\n",
      "utf8",
    );

    const w = makeSpecContext(env);
    expect(
      await specCommand.run(["diff", "--base", baseFile, "--head", weakFile, "--json"], w.ctx),
    ).toBe(2);
    const wRep = JSON.parse(w.io.outLines.join("")) as {
      solver: string;
      verdict: string;
      weakeningWitness?: string;
    };
    expect(wRep.solver).toBe("z3");
    expect(wRep.verdict).toBe("WEAKENED");
    expect(wRep.weakeningWitness).toContain("requests_per_min=");

    const t = makeSpecContext(env);
    expect(
      await specCommand.run(["diff", "--base", baseFile, "--head", tightFile, "--json"], t.ctx),
    ).toBe(0);
    expect(JSON.parse(t.io.outLines.join("")).verdict).toBe("TIGHTENED");

    const e = makeSpecContext(env);
    expect(
      await specCommand.run(["diff", "--base", baseFile, "--head", eqFile, "--json"], e.ctx),
    ).toBe(0);
    expect(JSON.parse(e.io.outLines.join("")).verdict).toBe("EQUIVALENT");
  });

  test("spec diff fails closed (exit 3) when z3 is unavailable, even if no weakening is found", async () => {
    env = await createTestEnv();
    const baseFile = join(env.root, "base.md");
    const weakFile = join(env.root, "weak.md");
    writeFileSync(baseFile, "- requests_per_min <= 100\n", "utf8");
    writeFileSync(weakFile, "- requests_per_min <= 500\n", "utf8");
    const noZ3 = makeSpecContext(env, join(env.root, "empty-bin"));
    expect(
      await specCommand.run(["diff", "--base", baseFile, "--head", weakFile, "--json"], noZ3.ctx),
    ).toBe(3);
    expect(JSON.parse(noZ3.io.outLines.join("")).solver).toBe("static-fallback");
    expect(noZ3.io.errLines.join("")).toContain("z3 unavailable");
  });
});
