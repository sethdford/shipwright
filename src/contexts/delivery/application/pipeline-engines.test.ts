import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const LEDGER = { evidence_cmd: "bun evidence.ts", ledger: { dual_control_cents: 10_000 } };
const HOLE = `contract V { function pay() external { msg.sender.call{value: 1}(""); paid = 1; } }`;
const SAFE = `contract V { function pay() external { paid = 1; msg.sender.call{value: 1}(""); } }`;

const booking = (credit: number) => {
  const legs = [
    { account: "cash", side: "debit", amountCents: 100 },
    { account: "sales", side: "credit", amountCents: credit },
  ];
  return JSON.stringify({ ledger: [{ txId: "t1", idempotencyKey: "k", preparerId: "a", legs }] });
};

interface Given {
  readonly config?: Record<string, unknown>;
  /** What the evidence command prints, build by build; null when it fails. */
  readonly prints?: readonly (string | null)[];
  readonly changed?: readonly string[];
  /** Files of the change and, below `/tmp/scratch`, of the base. */
  readonly files?: Readonly<Record<string, string>>;
}

/** A whole run whose `compound_quality` stage has these settings. */
async function run({ config = {}, prints = [], changed = [], files = {} }: Given) {
  const stage = { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config };
  const stages = [...TEMPLATE.stages.slice(0, 4).filter((s) => s.id !== "plan"), stage];
  const { ports, artifacts } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const goals: string[] = [];
  const commands: string[] = [];
  let printed = 0;
  const root = await ports.git.repoRoot("/repo");
  const at = (path: string) =>
    path.startsWith("/") ? path : `${root.ok ? root.value : ""}/${path}`;
  for (const [path, text] of Object.entries(files)) artifacts.set(at(path), text);
  const parsed = parsePipelineArgs(["start", "--goal", "Add fees", "--test-cmd", "bun test"]);
  if (!parsed.ok) throw new Error(parsed.error);
  const lines: string[] = [];
  const ended = await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      git: { ...ports.git, changedFiles: async () => changed, forkPoint: async () => "base1" },
      commands: {
        run: async (cmd, cwd, ms) => {
          commands.push(cmd);
          if (cmd !== LEDGER.evidence_cmd) return ports.commands.run(cmd, cwd, ms);
          const said = prints[Math.min(printed++, prints.length - 1)];
          const output = said ?? "Error: no database";
          return ok({ passed: said !== null, timedOut: false, tail: output, output });
        },
      },
      loopRunner: {
        runBuildLoop: async (req) => {
          goals.push(req.goal);
          // The build repairs the contract that it was told about.
          if (req.goal.includes("SOL-03")) artifacts.set(at("Vault.sol"), SAFE);
          return ok({ output: "LOOP_COMPLETE" });
        },
      },
    },
    (l) => {
      lines.push(l);
    },
  );
  const kept = artifacts.get(at(".claude/pipeline-artifacts/engine-checks.json"));
  const message = ended.ok ? "" : ended.error.message;
  return {
    exitCode: ended.ok ? ended.value.exitCode : -1,
    message,
    goals,
    commands,
    log: lines.join("\n"),
    kept: kept ? JSON.parse(kept) : null,
  };
}

test("a wrong record sends the change back with the reason, and a right one lets it on", async () => {
  const r = await run({ config: LEDGER, prints: [`log\n${booking(99)}`, booking(100)] });
  expect([r.exitCode, r.goals.length]).toEqual([0, 2]);
  expect(r.goals[1]).toContain("double-entry imbalance debits=100 != credits=99");
  expect(r.log).toContain("✗ Ledger: 1 problem(s)");
  expect(r.log).toContain("✓ Ledger, 1 checked");
  expect(r.kept).toEqual([{ id: "ledger", title: "Ledger", judged: 1, wrong: [] }]);
});

test("a command that fails, or prints no record, stops the change", async () => {
  const failed = await run({ config: LEDGER, prints: [null] });
  expect(failed.exitCode).not.toBe(0);
  expect(failed.goals[1]).toContain("no database");
  const silent = await run({ config: LEDGER, prints: ["all fine"] });
  expect(silent.exitCode).not.toBe(0);
  expect(silent.goals[1]).toContain("printed no record");
});

test("settings that cannot work stop the run before it spends anything", async () => {
  const r = await run({ config: { evidence_cmd: "x", ledger: {} } });
  expect(r.message).toContain("ledger.dual_control_cents must be a number");
  expect(r.goals).toEqual([]);
});

test("a hole in a contract is found without any setting, and goes back to the build once", async () => {
  const r = await run({ changed: ["Vault.sol", "a.ts"], files: { "Vault.sol": HOLE } });
  expect([r.exitCode, r.goals.length]).toEqual([0, 2]);
  expect(r.goals[1]).toContain("Vault.sol: SOL-03");
  expect(r.goals[1]).toContain("in pay");
});

test("a hole that the base has too, and a change without such code, cost nothing", async () => {
  const files = { "Vault.sol": HOLE, "/tmp/scratch/Vault.sol": HOLE };
  const old = await run({ changed: ["Vault.sol"], files });
  expect([old.exitCode, old.goals.length]).toEqual([0, 1]);
  const plain = await run({ changed: ["a.ts"], files: { "a.ts": "x" } });
  expect([plain.exitCode, plain.kept]).toEqual([0, null]);
  expect(plain.commands).not.toContain(LEDGER.evidence_cmd);
});

test("a panic in Rust counts only in firmware", async () => {
  const code = "fn f() { x.unwrap(); }";
  const host = await run({ changed: ["src/a.rs"], files: { "src/a.rs": code } });
  expect(host.exitCode).toBe(0);
  const files = { "src/a.rs": code, "src/lib.rs": "#![no_std]\nmod a;" };
  const firmware = await run({ changed: ["src/a.rs"], files });
  expect(firmware.goals[1]).toContain("src/a.rs: FW-02");
});
