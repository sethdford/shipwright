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

function makeSpecContext(testEnv: TestEnv) {
  const io = captureIO();
  const procEnv: Record<string, string | undefined> = {
    HOME: testEnv.home,
    SHIPWRIGHT_STATE_DIR: testEnv.stateDir,
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/bin",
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
});
