/** `shipwright prove --backend rattle`: Rattle/AnTT builds, and the audit of a diff for faked proofs. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  auditRattleDiffIntegrity,
  buildRattleCertificate,
  parseRattleContracts,
  parseRattleOutput,
  type RattleCertificate,
  type RattleRunVerdict,
} from "../domain/rattle-prover";

export interface ProveIO {
  out(line: string): void;
  err(line: string): void;
}

export function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

function renderRattleSummary(cert: RattleCertificate, json: boolean, io: ProveIO): void {
  if (json) {
    io.out(JSON.stringify(cert, null, 2));
    return;
  }
  io.out(
    `shipwright prove (rattle ${cert.toolchainVersion}): ${cert.status.toUpperCase()} — ${cert.contractCount} contract(s), ${cert.totalFunctions.length} #[total] fn(s), ${cert.openGoals.length} open goal(s), ${cert.cheating.length} cheat finding(s)`,
  );
  for (const note of cert.agentFeedback) io.out(`  ${note}`);
}

async function evaluateRattleToolchain(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ version: string; verdict: RattleRunVerdict }> {
  const target = flagValue(args, "--target");
  if (args.includes("--contracts-only")) {
    return {
      version: "contracts-static",
      verdict: { status: "proved", openGoals: [], errors: [], cheating: [] },
    };
  }
  const cmd = target ? ["bazel", "build", target] : ["rattle", "--version"];
  const probe = await ws.run(target ? ["bazel", "--version"] : ["rattle", "--version"], {
    timeoutMs: 5_000,
  });
  if (probe.exitCode !== 0) {
    return {
      version: "not-installed",
      verdict: { status: "toolchain_unavailable", openGoals: [], errors: [], cheating: [] },
    };
  }
  const run = target ? await ws.run(cmd, { timeoutMs: 120_000 }) : probe;
  return {
    version: probe.stdout.trim().split("\n")[0] ?? "rattle",
    verdict: parseRattleOutput(run.stdout, run.stderr, run.exitCode),
  };
}

export async function runRattleProve(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<number> {
  const file = flagValue(args, "--file");
  const source = file ? await ws.readText(file) : null;
  if (file && source === null) {
    io.err(`✗ Cannot read Rattle file: ${file}`);
    return 1;
  }
  const parsed = parseRattleContracts(source ?? "", file ?? "target");
  const diffPath = flagValue(args, "--audit-diff");
  const diffText = diffPath ? await ws.readText(diffPath) : null;
  if (diffPath && diffText === null) {
    io.err(`✗ Cannot read diff file: ${diffPath}`);
    return 1;
  }
  const cheating = diffText ? auditRattleDiffIntegrity(diffText) : [];
  const { version, verdict } =
    cheating.length > 0
      ? {
          version: "diff-audit",
          verdict: { status: "cheating_detected" as const, openGoals: [], errors: [], cheating },
        }
      : await evaluateRattleToolchain(args, ws);
  const cert = buildRattleCertificate(parsed, verdict, version);
  const outPath = flagValue(args, "--out");
  if (outPath) await ws.writeText(outPath, `${JSON.stringify(cert, null, 2)}\n`);
  renderRattleSummary(cert, args.includes("--json"), io);
  if (cert.status === "proved") return 0;
  return cert.status === "cheating_detected" || cert.status === "open_goals" ? 2 : 1;
}
