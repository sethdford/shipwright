import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runProveSandbox } from "./sandbox-cli";

const SELF_TEST = JSON.stringify({
  verifier: "sandbox-rs",
  zero_external_crates: true,
  seccompActive: true,
  noNewPrivs: true,
  landlockAbi: 0,
  blockedAfInet: true,
  blockedAfInet6: true,
  blockedPtrace: true,
  allowedSafeSyscalls: true,
  allowedFileWork: true,
  bpfInstructions: 23,
  PASS: true,
});
const DUMP = JSON.stringify({
  schema: "seccomp-bpf-dump-1",
  arch: "x86_64",
  auditArch: 0xc000003e,
  forbiddenSyscalls: [101],
  blockedSocketDomains: [2],
  instructions: [{ pc: 0, code: 0x06, jt: 0, jf: 0, k: 0x80000000 }],
});

/** Answers in place of the sandbox and of Z3. */
async function prove(answers: { dump?: string; z3?: string; selfTestExit?: number }) {
  const lines: string[] = [];
  const run = async (argv: readonly string[]) => {
    const done = (stdout: string, exitCode = 0) => ({
      exitCode,
      stdout,
      stderr: "",
      timedOut: false,
    });
    if (argv.includes("--self-test")) return done(SELF_TEST, answers.selfTestExit ?? 0);
    if (argv.includes("--dump-bpf")) return done(answers.dump ?? DUMP);
    return done(argv[0] === "z3" ? (answers.z3 ?? "unsat") : "");
  };
  const ws = {
    cwd: "/repo",
    home: "/home/dev",
    run,
    readText: async () => null,
    writeText: async () => undefined,
    exists: async () => true,
  } as unknown as WorkspaceStore;
  const code = await runProveSandbox(["--hermetic", "--json"], ws, { out: (l) => lines.push(l) });
  return { code, report: JSON.parse(lines.join("\n")) };
}

test("passes when the kernel enforces the filter and Z3 finds no way around it", async () => {
  const { code, report } = await prove({});
  expect(code).toBe(0);
  expect(report).toMatchObject({ passed: true, hermetic: true, z3BpfProof: { instructions: 1 } });
});

test.each([
  ["Z3 finds a way around the filter", { z3: "sat" }, "BYPASS_SAT"],
  ["Z3 gives no answer", { z3: "" }, "ERROR"],
  ["the filter cannot be read", { dump: "no json" }, "ERROR"],
  ["the filter has an unknown step", { dump: DUMP.replace('"code":6', '"code":255') }, "ERROR"],
  ["the sandbox does not start", { selfTestExit: 1 }, "PROVED_UNSAT"],
])("fails when %s", async (_why, answers, verdict) => {
  const { code, report } = await prove(answers);
  expect(code).toBe(2);
  expect(report).toMatchObject({ passed: false, z3BpfProof: { verdict } });
});
