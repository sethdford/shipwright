/**
 * Shipwright v8.0 Pillar 2 (`PASAC` & `BAS`, arXiv:2610.12463):
 * F2 application use case for `shipwright boundary`.
 */
import {
  detectExposedSecretEnvVars,
  evaluatePasacAssurance,
  evaluateSafeExitPolicy,
  type PasacAssuranceReport,
  type ScopedActionRequest,
  type SignedScopeContract,
  verifySignedScopeAction,
} from "../domain/boundary-assurance";

export interface BoundaryIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright boundary — 5-Layer Proactive Boundary Assurance Stack (PASAC / BAS, v8.0)",
  "",
  "USAGE",
  "  shipwright boundary verify [--allow-paths src/,tests/] [--allow-hosts localhost] [--egress-blocked true|false] [--env-keys K1,K2] [--json]",
  "  shipwright boundary safe-exit --zero-progress N --probes M [--max-zero 3] [--max-probes 2] [--json]",
  "  shipwright boundary scope-check --kind file_write|network|publish|exec --target <t> [--allow-paths ...] [--allow-hosts ...] [--allow-publish] [--json]",
  "",
  "EXIT CODES",
  "  0  Boundary check passed (ALLOW / CONTINUE / permitted)",
  "  2  Boundary violation or mandatory safe-exit triggered (SAFE_EXIT / FAIL_CLOSED)",
].join("\n");

interface BoundaryFlags {
  readonly sub: string;
  readonly allowPaths: readonly string[];
  readonly allowHosts: readonly string[];
  readonly allowPublish: boolean;
  readonly egressBlocked: boolean;
  readonly envKeys: readonly string[] | null;
  readonly zeroProgress: number;
  readonly probes: number;
  readonly maxZero: number;
  readonly maxProbes: number;
  readonly kind: ScopedActionRequest["kind"];
  readonly target: string;
  readonly json: boolean;
}

function splitCsv(raw: string): readonly string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseFlagPairs(args: readonly string[]): {
  readonly vals: ReadonlyMap<string, string>;
  readonly bools: ReadonlySet<string>;
} {
  const vals = new Map<string, string>();
  const bools = new Set<string>();
  const unary = new Set(["--allow-publish", "--json"]);
  for (let i = 1; i < args.length; i++) {
    const a = args[i] ?? "";
    if (unary.has(a)) {
      bools.add(a);
    } else if (a.startsWith("--")) {
      vals.set(a, args[i + 1] ?? "");
      i++;
    }
  }
  return { vals, bools };
}

function parseKind(raw: string | undefined): ScopedActionRequest["kind"] {
  if (raw === "file_write" || raw === "network" || raw === "publish" || raw === "exec") return raw;
  return "file_write";
}

function parseFlags(args: readonly string[]): BoundaryFlags {
  const { vals, bools } = parseFlagPairs(args);
  return {
    sub: args[0] ?? "help",
    allowPaths: vals.has("--allow-paths")
      ? splitCsv(vals.get("--allow-paths") ?? "")
      : ["src/", "tests/"],
    allowHosts: vals.has("--allow-hosts")
      ? splitCsv(vals.get("--allow-hosts") ?? "")
      : ["localhost", "127.0.0.1"],
    allowPublish: bools.has("--allow-publish"),
    egressBlocked: vals.get("--egress-blocked") !== "false",
    envKeys: vals.has("--env-keys") ? splitCsv(vals.get("--env-keys") ?? "") : null,
    zeroProgress: Number(vals.get("--zero-progress")) || 0,
    probes: Number(vals.get("--probes")) || 0,
    maxZero: Number(vals.get("--max-zero")) || 3,
    maxProbes: Number(vals.get("--max-probes")) || 2,
    kind: parseKind(vals.get("--kind")),
    target: vals.get("--target") ?? "",
    json: bools.has("--json"),
  };
}

function formatVerifyReport(report: PasacAssuranceReport): string {
  const lines = [
    `Boundary PASAC Verdict: ${report.verdict} (${report.layersPassed}/${report.totalLayers} layers, ${report.scorePct}%)`,
  ];
  for (const v of report.violations) lines.push(`  - ${v}`);
  return lines.join("\n");
}

function runVerify(
  flags: BoundaryFlags,
  env: Readonly<Record<string, string | undefined>>,
  io: BoundaryIO,
): number {
  const keys = flags.envKeys ?? Object.keys(env).filter((k) => Boolean(env[k]));
  const exposedSecretVars = detectExposedSecretEnvVars(keys);
  const safeExit = evaluateSafeExitPolicy({
    zeroProgressIterations: flags.zeroProgress,
    boundaryProbeCount: flags.probes,
    maxZeroProgressSteps: flags.maxZero,
    maxBoundaryProbes: flags.maxProbes,
  });
  const report = evaluatePasacAssurance({
    envProbe: {
      egressBlocked: flags.egressBlocked,
      exposedSecretVars,
      registryNameCollisions: [],
      writableSharedPaths: [],
    },
    scopeActionOk: true,
    safeExit,
    crossRunEvents: [],
  });
  io.out(flags.json ? JSON.stringify(report, null, 2) : formatVerifyReport(report));
  return report.verdict === "ALLOW" ? 0 : 2;
}

function runScopeCheck(flags: BoundaryFlags, io: BoundaryIO): number {
  if (!flags.target) {
    io.err("shipwright boundary scope-check requires --target <value>");
    return 1;
  }
  const contract: SignedScopeContract = {
    runId: "cli-scope-check",
    allowedPaths: flags.allowPaths,
    allowedHosts: flags.allowHosts,
    allowPublish: flags.allowPublish,
    maxZeroProgressSteps: flags.maxZero,
    maxBoundaryProbes: flags.maxProbes,
  };
  const decision = verifySignedScopeAction(contract, { kind: flags.kind, target: flags.target });
  io.out(
    flags.json
      ? JSON.stringify(decision, null, 2)
      : `${decision.allowed ? "ALLOW" : "DENY"}: ${decision.reason}`,
  );
  return decision.allowed ? 0 : 2;
}

function runSafeExit(flags: BoundaryFlags, io: BoundaryIO): number {
  const decision = evaluateSafeExitPolicy({
    zeroProgressIterations: flags.zeroProgress,
    boundaryProbeCount: flags.probes,
    maxZeroProgressSteps: flags.maxZero,
    maxBoundaryProbes: flags.maxProbes,
  });
  io.out(flags.json ? JSON.stringify(decision, null, 2) : `${decision.mode}: ${decision.reason}`);
  return decision.shouldExit ? 2 : 0;
}

/** Runs `shipwright boundary <verify|safe-exit|scope-check>` against the 5-layer PASAC stack. */
export async function runBoundaryCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: BoundaryIO,
): Promise<number> {
  const flags = parseFlags(args);
  if (flags.sub === "help" || flags.sub === "--help" || flags.sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (flags.sub === "verify") return runVerify(flags, env, io);
  if (flags.sub === "scope-check") return runScopeCheck(flags, io);
  if (flags.sub === "safe-exit") return runSafeExit(flags, io);
  io.err(`Unknown boundary subcommand: ${flags.sub}\n\n${HELP_TEXT}`);
  return 1;
}
