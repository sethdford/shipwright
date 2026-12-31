/** Use case for `shipwright redteam` (F2 — depends on ports only). */
import {
  evaluateExploitGate,
  parseRedteamArgs,
  renderRedteamHelp,
  scanDiffAttackSurface,
  scanLimits,
} from "../domain/redteam";
import {
  buildSupplyChainLock,
  type SupplyChainLockfile,
  verifySupplyChainPins,
} from "../domain/supply-chain";
import type { RedteamPort } from "../redteam-ports";

export interface RedteamIO {
  out(line: string): void;
  err(line: string): void;
}

async function handleScan(
  baseRef: string,
  pocCmd: string | undefined,
  json: boolean,
  port: RedteamPort,
  io: RedteamIO,
): Promise<number> {
  const diff = await port.gitDiff(baseRef);
  if (diff === null) {
    io.err(
      `✗ redteam scan: git cannot compare with ${baseRef}, so nothing was scanned (--base <ref>)`,
    );
    return 1;
  }
  const candidates = scanDiffAttackSurface(diff);
  const poc = pocCmd ? await port.runSandboxedPoc(pocCmd) : null;
  const gate = evaluateExploitGate(candidates, poc, scanLimits(diff));
  const report =
    diff.trim() || poc ? gate : { ...gate, summary: "No changes to scan.", limits: [] };
  await port.recordEvent("redteam.scan", {
    verdict: report.verdict,
    candidates: candidates.length,
    exploited: poc?.exploited ?? false,
  });
  if (json) {
    io.out(JSON.stringify(report, null, 2));
  } else {
    io.out(`▸ Redteam verdict: ${report.verdict} — ${report.summary}`);
    for (const c of candidates) io.out(`  [${c.severity}] ${c.file}:${c.line} (${c.category})`);
    for (const limit of report.limits) io.out(`  Not checked: ${limit}`);
  }
  return report.verdict === "blocked_exploit_confirmed" ? 1 : 0;
}

async function handleVerifyPatch(
  pocCmd: string,
  json: boolean,
  port: RedteamPort,
  io: RedteamIO,
): Promise<number> {
  if (!pocCmd) {
    io.err("✗ Usage: shipwright redteam verify-patch --poc <cmd>");
    return 1;
  }
  const poc = await port.runSandboxedPoc(pocCmd);
  const neutralized = !poc.exploited;
  await port.recordEvent("redteam.verify_patch", { neutralized, exitCode: poc.exitCode });
  if (json) {
    io.out(JSON.stringify({ neutralized, poc }, null, 2));
  } else if (neutralized) {
    io.out("✓ Patch verified: exploit PoC neutralized.");
  } else {
    io.err(`✗ Patch failed: exploit PoC still triggered (exit=${poc.exitCode}).`);
  }
  return neutralized ? 0 : 1;
}

async function handlePin(
  outPath: string,
  json: boolean,
  port: RedteamPort,
  io: RedteamIO,
): Promise<number> {
  const assets = await port.listSupplyChainAssets();
  const lock = buildSupplyChainLock(assets, port.nowIso());
  await port.writeText(outPath, `${JSON.stringify(lock, null, 2)}\n`);
  await port.recordEvent("redteam.supply_chain_pinned", { count: lock.pins.length, outPath });
  if (json) io.out(JSON.stringify(lock, null, 2));
  else io.out(`✓ Pinned ${lock.pins.length} MCP/skill asset(s) to ${outPath}`);
  return 0;
}

async function handleVerifyPins(
  lockPath: string,
  json: boolean,
  port: RedteamPort,
  io: RedteamIO,
): Promise<number> {
  const raw = await port.readText(lockPath);
  if (!raw) {
    io.err(`✗ Lockfile not found: ${lockPath}`);
    return 1;
  }
  let lock: SupplyChainLockfile;
  try {
    lock = JSON.parse(raw) as SupplyChainLockfile;
  } catch {
    io.err(`✗ Invalid JSON lockfile: ${lockPath}`);
    return 1;
  }
  const audit = verifySupplyChainPins(lock, await port.listSupplyChainAssets());
  await port.recordEvent("redteam.supply_chain_verified", {
    passed: audit.passed,
    violations: audit.violations.length,
  });
  if (json) {
    io.out(JSON.stringify(audit, null, 2));
  } else if (audit.passed) {
    io.out(`✓ Supply chain verified (${audit.checked} asset(s) pinned & clean).`);
  } else {
    io.err(`✗ Supply chain verification failed (${audit.violations.length} violation(s)):`);
    for (const v of audit.violations) io.err(`  [${v.kind}] ${v.path}: ${v.detail}`);
  }
  return audit.passed ? 0 : 1;
}

export async function runRedteam(
  args: readonly string[],
  port: RedteamPort,
  io: RedteamIO,
): Promise<number> {
  const action = parseRedteamArgs(args);
  if (action.kind === "help") {
    io.out(renderRedteamHelp());
    return 0;
  }
  if (action.kind === "unknown") {
    io.err(`✗ Unknown subcommand: ${action.sub}`);
    return 1;
  }
  if (action.kind === "scan")
    return handleScan(action.baseRef, action.pocCmd, action.json, port, io);
  if (action.kind === "verify-patch")
    return handleVerifyPatch(action.pocCmd, action.json, port, io);
  if (action.kind === "pin") return handlePin(action.outPath, action.json, port, io);
  return handleVerifyPins(action.lockPath, action.json, port, io);
}
