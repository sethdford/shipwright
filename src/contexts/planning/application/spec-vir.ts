/**
 * Pillar 1 (v12.0, ADR-0037): F2 application handlers for `shipwright spec vir` and
 * `shipwright spec challenge`, supporting live `git diff HEAD` and v12 telemetry persistence.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { parseZ3SpecOutput } from "../domain/spec-compiler";
import { detectSpecSatisficing, type SatisficingChallengeReport } from "../domain/spec-satisficing";
import { lowerVirAllTargets, type VirLoweringBundle } from "../domain/verification-ir";

export interface SpecVirIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_VIR_SPEC = [
  "# Lease & Budget Contract",
  "Precondition: retries >= 0",
  "Invariant: retries <= 3",
  "Postcondition: budgetRemaining >= 0",
  "Invariant: maxWorkers >= 1",
].join("\n");

const DEMO_CHALLENGE_SPEC = [
  "Create a retryable webhook dispatch handler for parallel worker queues.",
  'Example payload: "order-alpha-99" and "customer-beta-42".',
  "Enforce numeric budget limit checks on every dispatch.",
].join("\n");

const DEMO_SATISFICING_DIFF = [
  "+++ b/src/dispatch.ts",
  "+export function dispatch(id: string) {",
  '+  if (id === "order-alpha-99") return true;',
  '+  if (id === "customer-beta-42") return true;',
  "+  return true;",
  "+}",
].join("\n");

function flagValue(args: readonly string[], flag: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? (args[idx + 1] ?? "") : "";
}

async function bumpV12Telemetry(ws: WorkspaceStore, field: string, delta = 1): Promise<void> {
  if (!ws.home || delta <= 0) return;
  const path = `${ws.home}/.shipwright/v12-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      cur = parsed as Record<string, unknown>;
    }
  } catch {
    cur = {};
  }
  const prev =
    typeof cur[field] === "number" && Number.isFinite(cur[field]) ? (cur[field] as number) : 0;
  cur[field] = prev + delta;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runLiveZ3Vir(
  ws: WorkspaceStore,
  smt2: string,
): Promise<{
  readonly solver: "z3" | "static" | "z3_error";
  readonly sat: boolean;
  readonly core: readonly string[];
}> {
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  if (res.exitCode === 127) return { solver: "static", sat: true, core: [] };
  if (res.timedOut) return { solver: "z3_error", sat: false, core: ["z3_timeout"] };
  const first = res.stdout.split(/\r?\n/).find((l) => l.trim() === "sat" || l.trim() === "unsat");
  if (!first) return { solver: "z3_error", sat: false, core: ["z3_unknown_or_error"] };
  const parsed = parseZ3SpecOutput(res.stdout);
  return { solver: "z3", sat: parsed.satisfiable, core: parsed.contradictingReqIds };
}

function renderVirHuman(
  bundle: VirLoweringBundle,
  target: string,
  z3: { readonly solver: string; readonly sat: boolean; readonly core: readonly string[] },
): string {
  if (target === "smt2") return bundle.smt2;
  if (target === "lean4") return bundle.lean4;
  if (target === "ts") return bundle.tsGuards;
  const lines = [
    `VIR-1 ${bundle.vir.name}: ${bundle.vir.variables.length} vars, ${bundle.vir.constraints.length} constraints (solver=${z3.solver}, sat=${z3.sat})`,
    ...bundle.contrapuntal.map(
      (r) =>
        `  ${r.constraintId}: ${r.plainEnglish} | accept: ${r.mustAccept} | reject: ${r.mustReject}`,
    ),
  ];
  if (z3.core.length > 0) lines.push(`  unsat-core: ${z3.core.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

async function specTextFor(
  ws: WorkspaceStore,
  file: string | undefined,
  demo: string | null,
): Promise<string | null> {
  if (demo !== null) return demo;
  return file ? await ws.readText(file) : null;
}

export async function runSpecVir(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecVirIO,
): Promise<number> {
  const file = flagValue(args, "--file") || flagValue(args, "-f");
  const target = flagValue(args, "--target") || "all";
  const demo = args.includes("--demo");
  const json = args.includes("--json");
  const text = await specTextFor(ws, file, demo ? DEMO_VIR_SPEC : null);
  if (text === null) {
    io.err(
      "Usage: shipwright spec vir --file <spec.md> [--target all|smt2|lean4|ts] [--demo] [--json]\n",
    );
    return 1;
  }
  const bundle = lowerVirAllTargets(text, demo ? "DemoContract" : "SpecContract");
  const z3 = await runLiveZ3Vir(ws, bundle.smt2);
  await bumpV12Telemetry(ws, "virDocumentsCompiled", 1);
  io.out(
    json ? `${JSON.stringify({ ...bundle, z3 }, null, 2)}\n` : renderVirHuman(bundle, target, z3),
  );
  return z3.sat ? 0 : 2;
}

function renderChallengeHuman(report: SatisficingChallengeReport): string {
  const lines = [
    `Spec Satisficing Audit: ${report.verdict} (score ${report.score}/100, checked ${report.obligationsChecked.length} obligations)`,
    ...report.findings.map(
      (f) =>
        `  [${f.severity.toUpperCase()}] ${f.kind}: ${f.message}\n    Challenge: ${f.counterfactualChallenge}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

async function resolveChallengeDiff(
  ws: WorkspaceStore,
  diffFile: string,
  demo: boolean,
): Promise<string | null> {
  if (demo) return DEMO_SATISFICING_DIFF;
  if (diffFile) return ws.readText(diffFile);
  const r = await ws.run(["git", "diff", "HEAD"], { timeoutMs: 10_000 }).catch(() => ({
    exitCode: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
  }));
  return r.exitCode === 0 ? r.stdout : "";
}

export async function runSpecChallenge(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecVirIO,
): Promise<number> {
  const specFile = flagValue(args, "--spec") || flagValue(args, "--file");
  const diffFile = flagValue(args, "--diff");
  const demo = args.includes("--demo");
  const json = args.includes("--json");
  const specText = await specTextFor(ws, specFile, demo ? DEMO_CHALLENGE_SPEC : null);
  if (specText === null) {
    io.err(
      "Usage: shipwright spec challenge --spec <spec.md> [--diff <patch.diff>] [--demo] [--json]\n",
    );
    return 1;
  }
  const diffText = await resolveChallengeDiff(ws, diffFile, demo);
  if (diffText === null) {
    io.err(`Diff file not found: ${diffFile}\n`);
    return 2;
  }
  const report = detectSpecSatisficing(specText, diffText);
  if (report.verdict === "SATISFICING_BLOCKED") {
    await bumpV12Telemetry(ws, "satisficingBlocked", 1);
  }
  io.out(json ? `${JSON.stringify(report, null, 2)}\n` : renderChallengeHuman(report));
  return report.verdict === "SATISFICING_BLOCKED" ? 2 : 0;
}
