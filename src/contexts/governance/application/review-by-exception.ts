/**
 * Pillar 3 (v7.0): F2 application use case for `shipwright exception check`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compileExceptionReviewBlueprint,
  type SquashedBlueprint,
} from "../domain/proofsquash-blueprint";
import {
  evaluateReviewByException,
  type ReviewByExceptionDecision,
} from "../domain/review-by-exception";

export interface ExceptionIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright exception — Spec-First Review-by-Exception & ProofSquash Blueprint Gate (v7.0)",
  "",
  "USAGE",
  "  shipwright exception check [--files a.ts,b.ts | --base main] [--blueprint] [--json]",
  "  shipwright exception blueprint [--files a.ts,b.ts | --base main] [--json]",
  "",
  "EXIT CODES",
  "  0  Zero-human-review eligible (pure implementation change)",
  "  2  Human exception review required (spec, verification kernel, or irreversible boundary)",
].join("\n");

interface ParsedArgs {
  readonly sub: string;
  readonly filesCsv: string;
  readonly baseRef: string;
  readonly blueprint: boolean;
  readonly json: boolean;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const sub = args[0] ?? "help";
  let filesCsv = "";
  let baseRef = "";
  let blueprint = sub === "blueprint";
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--files" && args[i + 1]) filesCsv = args[++i] ?? "";
    else if (a === "--base" && args[i + 1]) baseRef = args[++i] ?? "";
    else if (a === "--blueprint") blueprint = true;
    else if (a === "--json") json = true;
  }
  return { sub, filesCsv, baseRef, blueprint, json };
}

function renderHuman(d: ReviewByExceptionDecision, bp?: SquashedBlueprint): string {
  const lines = [`exception: ${d.mode}`, `  ${d.summary}`];
  for (const f of d.exceptionFiles) lines.push(`  ! [${f.plane}] ${f.path} (${f.reason})`);
  if (bp) lines.push("", bp.markdown);
  return `${lines.join("\n")}\n`;
}

async function resolveChangedPaths(opts: ParsedArgs, ws: WorkspaceStore): Promise<string[]> {
  if (opts.filesCsv) {
    return opts.filesCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const ref = opts.baseRef || "HEAD~1";
  const diff = await ws.run(["git", "diff", "--name-only", ref], { timeoutMs: 10_000 });
  if (diff.exitCode !== 0) return [];
  return diff.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function runReviewByException(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ExceptionIO,
): Promise<number> {
  const opts = parseArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub !== "check" && opts.sub !== "blueprint") {
    io.err(`Unknown exception subcommand: ${opts.sub}\n`);
    return 1;
  }
  const paths = await resolveChangedPaths(opts, ws);
  const decision = evaluateReviewByException(paths);
  const blueprint =
    opts.blueprint && decision.exceptionFiles.length > 0
      ? compileExceptionReviewBlueprint(
          paths,
          decision.exceptionFiles.map((f) => ({
            path: f.path,
            category: f.plane,
            reason: f.reason,
          })),
        )
      : undefined;
  const payload = blueprint ? { ...decision, blueprint } : decision;
  io.out(opts.json ? `${JSON.stringify(payload, null, 2)}\n` : renderHuman(decision, blueprint));
  return decision.zeroHumanReviewEligible ? 0 : 2;
}
