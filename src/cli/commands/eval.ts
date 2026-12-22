import { runEvalProbesCli, runLiveGateMutatorCli } from "../../contexts/delivery";
import {
  compareEval,
  mineRepoHoldout,
  type RatchetReport,
  renderVerifierAuditSummary,
  runHoldoutManifest,
  runVerifierAudit,
  summarizeEval,
} from "../../contexts/quality";
import type { Command, CommandContext } from "../command";
import { isHelpRequest, usageError } from "../shared";
import {
  type AuditEvalFlags,
  type MineFlags,
  parseEvalFlags,
  type RunEvalFlags,
  type ScoreOrRatchetFlags,
} from "./eval-flags";

const usage = `USAGE
  shipwright eval score --results FILE [--k N] [--json]
  shipwright eval ratchet --incumbent FILE --candidate FILE [--k N] [--json]
  shipwright eval mine [--repo OWNER/NAME] [--limit N] [--since DATE] [--split auto|dev|holdout] [--out FILE] [--json]
  shipwright eval run --manifest FILE --policy NAME [--split all|dev|holdout] [--limit N] [--k N] [--mode base|head] [--out FILE] [--json]
  shipwright eval audit (--files FILE1,FILE2 | --demo) [--json]
  shipwright eval mutate-gates [--json]
  shipwright eval probes (--files FILE1,FILE2 | --demo) [--json]

DESCRIPTION
  Scores eval runs, applies the paired ratchet rule (W2-13), mines historical bug-fix commits into
  a validated HoldoutManifest (W2-23, #8639), executes manifests in isolated git worktrees (W2-22),
  audits verifier soundness (CVDP-Verified, v11.0), injects live red-team faults into production
  gates (Honesty Kit, v13.0), or runs De Bruijn AST & dynamic semantic invariant probes (v13.0).

OPTIONS
  --k N           Runs that must all pass, 1 to 10 (default 3 for score/ratchet, 1 for run)
  --limit N       Max holdout cases to mine or run (1 to 100)
  --since DATE    Only scan commits since ISO/git date (mine)
  --split S       Case split: auto|dev|holdout (mine) or all|dev|holdout (run)
  --mode base|head  Checkout ref inside disposable worktrees (run, default head)
  --out FILE      Write HoldoutManifest (mine) or EvalResults (run) JSON to FILE
  --json          Print the full result as JSON

EXIT CODES
  0  scored, mined, ran, or candidate accepted   3  candidate rejected
  1  could not read, mine, run, or score         2  usage error`;

async function readJson(ctx: CommandContext, path: string): Promise<unknown | Error> {
  const raw = await ctx.files().readText(path);
  if (!raw.ok) return new Error(`cannot read ${path}: ${raw.error.message}`);
  try {
    return JSON.parse(raw.value);
  } catch {
    return new Error(`${path} is not JSON`);
  }
}

function describe(r: RatchetReport): string {
  const v = r.verdict;
  const mark = v.accept ? "✓ accept" : "✗ reject";
  const cost = v.medianCostRatio === null ? "—" : v.medianCostRatio.toFixed(3);
  return [
    `${mark} ${r.candidate} over ${r.incumbent}: ${v.reason}`,
    `  cases ${v.cases} · wins ${v.wins} · losses ${v.losses} · ties ${v.ties}`,
    `  sign test p ${v.signTestP.toFixed(4)} · median cost ratio ${cost}`,
  ].join("\n");
}

async function runMine(flags: MineFlags, ctx: CommandContext): Promise<number> {
  const res = await mineRepoHoldout(ctx.workspace(), flags.opts);
  if (!res.ok) return fail(ctx, res.error);
  const r = res.value;
  if (flags.json) {
    ctx.io.out(JSON.stringify(r, null, 2));
    return 0;
  }
  const t = r.byTier;
  const outNote = flags.opts.outFile ? ` -> ${flags.opts.outFile}` : "";
  ctx.io.out(
    `Mined ${r.manifest.cases.length} holdout case(s) from ${r.scannedCommits} commits (${r.manifest.repo})${outNote}`,
  );
  ctx.io.out(
    `  splits: holdout=${r.bySplit.holdout}, dev=${r.bySplit.dev} · tiers: trivial=${t.trivial} small=${t.small} medium=${t.medium} large=${t.large}`,
  );
  return 0;
}

async function runEval(flags: RunEvalFlags, ctx: CommandContext): Promise<number> {
  const res = await runHoldoutManifest(ctx.workspace(), flags.opts);
  if (!res.ok) return fail(ctx, res.error);
  const { summary: s, results, executions } = res.value;
  if (flags.json) {
    ctx.io.out(JSON.stringify(res.value, null, 2));
    return 0;
  }
  const outNote = flags.opts.outFile ? ` -> ${flags.opts.outFile}` : "";
  ctx.io.out(
    `${s.policy} (${flags.opts.mode}): pass^${s.k} ${(s.meanPassK * 100).toFixed(1)}% over ${s.cases.length} case(s), ${s.runs} trial(s)${outNote}`,
  );
  for (const e of executions) {
    ctx.io.out(`  ${e.pass ? "✓" : "✗"} ${e.caseId} (trial ${e.trial}): ${e.detail}`);
  }
  if (results.vetoes.protectedPathTouched || results.vetoes.oracleTampering) {
    ctx.io.err("✗ eval: veto triggered (protected path or oracle tampering)");
  }
  return 0;
}

async function runScoreOrRatchet(flags: ScoreOrRatchetFlags, ctx: CommandContext): Promise<number> {
  const { io } = ctx;
  const loaded: Record<string, unknown> = {};
  for (const [name, path] of Object.entries(flags.files)) {
    const value = await readJson(ctx, path);
    if (value instanceof Error) return fail(ctx, value.message);
    loaded[name] = value;
  }
  if (flags.sub === "score") {
    const r = summarizeEval(loaded.results, flags.k);
    if (!r.ok) return fail(ctx, r.reason);
    const s = r.value;
    const line = `${s.policy}: pass^${s.k} ${(s.meanPassK * 100).toFixed(1)}% over ${s.cases.length} case(s), ${s.runs} run(s), $${s.totalCostUsd.toFixed(2)}`;
    io.out(flags.json ? JSON.stringify(s, null, 2) : line);
    return 0;
  }
  const r = compareEval(loaded.incumbent, loaded.candidate, flags.k);
  if (!r.ok) return fail(ctx, r.reason);
  io.out(flags.json ? JSON.stringify(r.value, null, 2) : describe(r.value));
  return r.value.verdict.accept ? 0 : 3;
}

async function runAudit(flags: AuditEvalFlags, ctx: CommandContext): Promise<number> {
  const res = await runVerifierAudit(ctx.workspace(), flags.opts);
  if (!res.ok) return fail(ctx, res.error);
  const r = res.value;
  ctx.io.out(flags.json ? JSON.stringify(r, null, 2) : renderVerifierAuditSummary(r));
  return r.sound ? 0 : 3;
}

function fail(ctx: CommandContext, reason: string): number {
  ctx.io.err(`✗ eval: ${reason}`);
  return 1;
}

export const evalCommand: Command = {
  name: "eval",
  aliases: [],
  summary:
    "Score eval runs (pass^k), ratchet policies, mine/run holdouts, audit verifiers, mutate gates, or run AST probes",
  usage,
  async run(args, ctx) {
    if (
      isHelpRequest(args, ["score", "ratchet", "mine", "run", "audit", "mutate-gates", "probes"])
    ) {
      ctx.io.out(usage);
      return 0;
    }
    const flags = parseEvalFlags(args);
    if (typeof flags === "string") return usageError(ctx.io, usage, flags);
    if (flags.sub === "mine") return runMine(flags, ctx);
    if (flags.sub === "run") return runEval(flags, ctx);
    if (flags.sub === "audit") return runAudit(flags, ctx);
    if (flags.sub === "mutate-gates") {
      return runLiveGateMutatorCli(flags.json ? ["--json"] : [], ctx.io, ctx.workspace());
    }
    if (flags.sub === "probes") {
      return runEvalProbesCli(flags, ctx.io, ctx.workspace());
    }
    return runScoreOrRatchet(flags, ctx);
  },
};
