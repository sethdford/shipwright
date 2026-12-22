/**
 * Wave E5: `shipwright merge-train` application use case.
 * Schedules speculative semantic merge waves across concurrent agent PRs
 * and verifies Merkle transcript provenance proofs.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  buildTranscriptMerkleTree,
  type MergeCandidate,
  planSpeculativeTrain,
  proveTranscriptInclusion,
  type TranscriptLeaf,
  verifyTranscriptInclusion,
} from "../domain/merge-train";

export interface MergeTrainIO {
  out(text: string): void;
  err(text: string): void;
}

export type MergeTrainSub = "plan" | "verify-merkle" | "help";

export interface MergeTrainArgs {
  readonly sub: MergeTrainSub;
  readonly inputPath?: string;
  readonly leafIndex: number;
  readonly demo: boolean;
  readonly json: boolean;
}

const HELP_TEXT = [
  "Usage: shipwright merge-train <plan|verify-merkle> [options]",
  "",
  "Speculative semantic merge queue & Merkle transcript provenance verifier.",
  "",
  "Options:",
  "  --input <path>   JSON array of MergeCandidate (for plan) or TranscriptLeaf (for verify-merkle)",
  "  --demo           Use the built-in sample data instead of --input",
  "  --leaf <index>   Leaf index to prove inclusion for verify-merkle (default: 0)",
  "  --json           Emit machine-readable JSON output",
].join("\n");

function subFor(first: string | undefined): MergeTrainSub {
  if (first === "plan" || first === "verify-merkle") return first;
  if (first === "--help" || first === "-h" || first === "help" || !first) return "help";
  return "plan";
}

export function parseMergeTrainArgs(argv: readonly string[]): MergeTrainArgs {
  const first = argv[0];
  const sub: MergeTrainSub = subFor(first);
  const rest = first === sub ? argv.slice(1) : argv;
  let inputPath: string | undefined;
  let leafIndex = 0;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--input" && rest[i + 1]) inputPath = rest[++i];
    else if (a === "--leaf" && rest[i + 1]) leafIndex = Number(rest[++i]) || 0;
  }
  return { sub, inputPath, leafIndex, demo: argv.includes("--demo"), json };
}

function defaultDemoCandidates(): MergeCandidate[] {
  return [
    {
      prNumber: 1,
      branch: "feat/quality-prove",
      title: "Formal Z3 proofs",
      riskTier: 0,
      touchedFiles: ["src/contexts/quality/domain/formal-prover.ts"],
      checksPassed: true,
      proofVerified: true,
    },
    {
      prNumber: 2,
      branch: "feat/orchestration-sre",
      title: "Autonomous SRE triggers",
      riskTier: 0,
      touchedFiles: ["src/contexts/orchestration/domain/sre-incident.ts"],
      checksPassed: true,
      proofVerified: true,
    },
  ];
}

const DEMO_LEAVES: readonly TranscriptLeaf[] = [
  {
    seq: 1,
    actor: "builder",
    modelFamily: "anthropic",
    tool: "z3_prove",
    target: "durability-fencing",
    digest: "unsat",
    timestamp: "2026-12-19T00:00:00Z",
  },
];

/** The rows of `--input`, the samples for `--demo`, or null after saying what is wrong. */
async function loadRows<T>(
  args: MergeTrainArgs,
  samples: readonly T[],
  ws: WorkspaceStore,
  io: MergeTrainIO,
): Promise<readonly T[] | null> {
  if (args.inputPath === undefined && args.demo) return samples;
  if (args.inputPath === undefined) {
    io.err(`✗ merge-train ${args.sub}: pass --input <path> or --demo\n`);
    return null;
  }
  try {
    const rows: unknown = JSON.parse((await ws.readText(args.inputPath)) ?? "");
    if (Array.isArray(rows)) return rows as T[];
  } catch {
    // reported below: a file that is missing or not JSON is not an empty merge queue
  }
  io.err(`✗ merge-train ${args.sub}: ${args.inputPath} is not a readable JSON array\n`);
  return null;
}

async function handlePlan(
  args: MergeTrainArgs,
  ws: WorkspaceStore,
  io: MergeTrainIO,
): Promise<number> {
  const candidates = await loadRows(args, defaultDemoCandidates(), ws, io);
  if (!candidates) return 2;
  const plan = planSpeculativeTrain(candidates);
  io.out(
    args.json
      ? `${JSON.stringify(plan, null, 2)}\n`
      : `Merge Train: ${plan.queued.length}/${plan.totalCandidates} queued across ${plan.waves.length} wave(s), ${plan.conflicts.length} conflict(s), ${plan.blocked.length} blocked\n`,
  );
  return 0;
}

async function handleVerifyMerkle(
  args: MergeTrainArgs,
  ws: WorkspaceStore,
  io: MergeTrainIO,
): Promise<number> {
  const leaves = await loadRows(args, DEMO_LEAVES, ws, io);
  if (!leaves) return 2;
  const tree = buildTranscriptMerkleTree(leaves);
  const proof = proveTranscriptInclusion(leaves, args.leafIndex);
  const valid = proof ? verifyTranscriptInclusion(proof) : false;
  io.out(
    args.json
      ? `${JSON.stringify({ schema: 1, root: tree.root, leafCount: tree.leafCount, modelFamilies: tree.modelFamilies, proof, valid }, null, 2)}\n`
      : `Merkle Transcript [${wordFor(valid, "VERIFIED", "INVALID")}] root=${tree.root.slice(0, 16)}... (${tree.leafCount} leaves)\n`,
  );
  return valid ? 0 : 2;
}

export async function runMergeTrain(
  argv: readonly string[],
  ws: WorkspaceStore,
  io: MergeTrainIO,
): Promise<number> {
  const args = parseMergeTrainArgs(argv);
  if (args.sub === "help") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (args.sub === "verify-merkle") return handleVerifyMerkle(args, ws, io);
  return handlePlan(args, ws, io);
}
