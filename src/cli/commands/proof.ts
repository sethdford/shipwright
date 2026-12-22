import {
  type ProofPlan,
  type ProofReport,
  runBrowserProof,
  runProof,
} from "../../contexts/quality";
import type { Command, CommandContext } from "../command";
import { adapterFailure, isHelpRequest, usageError } from "../shared";
import { parseProofFlags } from "./proof-flags";

const usage = `USAGE
  shipwright proof run     [--base REF] [--mode off|advisory|enforce] [--publish|--no-publish]
                           [--label NAME] [--out DIR] [--no-video] [--format text|json|markdown]
  shipwright proof plan    [--base REF] [--format text|json]
  shipwright proof browser --url <URL> [--expect TEXT] [--forbid TEXT] [--status N] [--json]

DESCRIPTION
  Run-the-app proof (ADR-0019) & Computer-Use Behavioral Proof (v6.0 Pillar 4): starts the app
  the current branch changed, drives changed flows, or verifies a live HTTP/DOM endpoint with
  SHA-256 evidence digests bindable into ProofReceipt attestations.`;

const SUBCOMMANDS = ["run", "plan", "browser"];

function renderPlan(plan: ProofPlan): string {
  const lines: string[] = [];
  if (plan.web) {
    lines.push(`web: ${plan.web.start.join(" ")} (${plan.web.source}, port ${plan.web.port})`);
    for (const f of plan.web.flows) lines.push(`  flow ${f.name}: ${f.steps.length} step(s)`);
  }
  for (const r of plan.cli) lines.push(`cli: ${r.argv.join(" ")} (expect exit ${r.expectExit})`);
  for (const n of plan.notes) lines.push(`note: ${n}`);
  return lines.length > 0 ? lines.join("\n") : "nothing to run";
}

function renderText(report: ProofReport): string {
  const lines = [`proof: ${report.verdict.status}${report.blocked ? " (blocked)" : ""}`];
  for (const f of report.verdict.failures) lines.push(`  ✗ ${f}`);
  for (const w of report.verdict.warnings) lines.push(`  ⚠ ${w}`);
  lines.push(`artifacts: ${report.baseUrl ?? report.outDir}`);
  return lines.join("\n");
}

function output(report: ProofReport, format: string): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "markdown") return report.section;
  return renderText(report);
}

async function run(args: readonly string[], ctx: CommandContext, dryRun: boolean): Promise<number> {
  const flags = parseProofFlags(args, ctx.env.SHIPWRIGHT_PROOF);
  if (typeof flags === "string") return usageError(ctx.io, usage, flags);
  const ports = ctx.proof(flags.outDir);
  const r = await runProof(ports, {
    baseRef: flags.base,
    mode: flags.mode,
    publish: flags.publish,
    label: flags.label,
    video: flags.video,
    dryRun,
  });
  if (!r.ok) return adapterFailure(ctx.io, "proof", r.error);
  if (dryRun) {
    ctx.io.out(
      flags.format === "json" ? JSON.stringify(r.value.plan, null, 2) : renderPlan(r.value.plan),
    );
    return 0;
  }
  ctx.io.out(output(r.value, flags.format));
  return r.value.blocked ? 3 : 0;
}

export const proofCommand: Command = {
  name: "proof",
  aliases: [],
  summary: "Run the changed app or live behavioral browser/HTTP probe as signed PR proof",
  usage,
  moreFlags: ["--browser"],
  async run(args, ctx) {
    if (isHelpRequest(args, SUBCOMMANDS)) {
      ctx.io.out(usage);
      return 0;
    }
    const [sub, ...rest] = args;
    if (sub === "run") return run(rest, ctx, false);
    if (sub === "plan") return run(rest, ctx, true);
    if (sub === "browser" || sub === "--browser") {
      return runBrowserProof(rest, ctx.browserProbe(), ctx.io);
    }
    return usageError(
      ctx.io,
      usage,
      sub === undefined ? "missing subcommand" : `unknown subcommand ${sub}`,
    );
  },
};
