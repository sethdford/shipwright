/**
 * Quality oversight board domain (`shipwright oversight`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

import { z } from "zod";
import { readFlags } from "../../../shared/kernel/flags";

const Members = z
  .array(
    z.object({ id: z.string().min(1), role: z.string().min(1), weight: z.number().positive() }),
  )
  .min(1);
export type OversightMember = z.infer<typeof Members>[number];

const Config = z.object({
  /** How many members have to vote. */
  quorum: z.number().int().min(1),
  /** The share of the votes' weight that decides. */
  approval_threshold: z.number().gt(0.5).max(1),
  /** Whether a senior reviewer decides when the board is split. */
  auto_escalate_tier2: z.boolean(),
});
export type OversightConfig = z.infer<typeof Config>;

export type OversightVerdict = "pending" | "approved" | "rejected" | "deadlock";

export interface OversightVote {
  readonly member: string;
  readonly approve: boolean;
  /** Why, in a sentence or two. */
  readonly reason: string;
}

export interface Board {
  readonly members: readonly OversightMember[];
  readonly config: OversightConfig;
}

/** The board as its two files describe it, or what is wrong with them. */
export function readBoard(members: string, config: string): Board | string {
  try {
    const board = {
      members: Members.parse(JSON.parse(members)),
      config: Config.parse(JSON.parse(config)),
    };
    const most = board.members.length;
    return board.config.quorum > most ? `quorum is more than the ${most} members` : board;
  } catch (error) {
    if (!(error instanceof z.ZodError)) return "members.json or config.json is no valid JSON";
    return error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ");
  }
}

export interface OversightReviewRecord {
  readonly id: string;
  readonly pr: string;
  readonly description: string;
  readonly status: OversightVerdict;
  readonly created_at: string;
  readonly votes?: readonly OversightVote[];
  /** Why the board could not decide, or how a split was settled. */
  readonly note?: string;
}

export const DEFAULT_OVERSIGHT_MEMBERS: readonly OversightMember[] = [
  { id: "security-reviewer", role: "Security & Trust Boundary", weight: 1.5 },
  { id: "architecture-reviewer", role: "Architecture & Fitness Rules", weight: 1.2 },
  { id: "reliability-reviewer", role: "Durability & Verification", weight: 1.0 },
];

export const DEFAULT_OVERSIGHT_CONFIG: OversightConfig = {
  quorum: 2,
  approval_threshold: 0.67,
  auto_escalate_tier2: true,
};

export function renderOversightHelp(): string {
  return [
    "shipwright oversight — Multi-Persona Quality Oversight Board",
    "",
    "USAGE:",
    "  shipwright oversight <command> [options]",
    "",
    "COMMANDS:",
    "  members                             List or initialize oversight board members",
    "  config show                         Show or initialize board quorum config",
    "  review --pr <N> [--description <T>] Have every member read a pull request and vote",
    "  gate --diff <file> [options]        The same for a diff in a file; exits 0 only when approved",
    "  stats                               Show oversight board review statistics",
    "  history                             Show completed oversight review history",
    "  help                                Show this help message",
    "",
    "Each member is Claude with that member's role. A verdict needs `quorum` votes and the share",
    "`approval_threshold` of their weight. When neither side has it, a senior reviewer decides if",
    "`auto_escalate_tier2` is true. Settings: ~/.shipwright/oversight/{members,config}.json",
  ].join("\n");
}

export interface OversightGateInput {
  readonly diffFile: string;
  readonly description: string;
  readonly rejectIf: string;
  readonly help?: boolean;
  readonly error?: string;
}

export function parseGateArgs(args: readonly string[]): OversightGateInput {
  let diffFile = "";
  let description = "";
  let rejectIf = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "-h" || a === "--help") return { diffFile, description, rejectIf, help: true };
    if (a === "--diff" && args[i + 1] !== undefined) diffFile = String(args[++i]);
    else if (a === "--description" && args[i + 1] !== undefined) description = String(args[++i]);
    else if (a === "--reject-if" && args[i + 1] !== undefined) rejectIf = String(args[++i]);
    else return { diffFile, description, rejectIf, error: `Unknown option: ${a}` };
  }
  return { diffFile, description, rejectIf };
}

export interface ReviewRequest {
  readonly pr: string;
  readonly description: string;
}

export function parseReviewArgs(args: readonly string[]): ReviewRequest | null {
  const flags = readFlags(args, ["--pr", "--description"]);
  const pr = flags.value("--pr") ?? "";
  if (!/^[1-9]\d*$/.test(pr)) return null;
  return { pr, description: flags.value("--description") || `Review for PR #${pr}` };
}

export function renderVerdict({ id, status, votes = [], note }: OversightReviewRecord): string {
  return [
    `Review ${id}: ${status}`,
    ...votes.map((v) => `  ${v.approve ? "✓" : "✗"} ${v.member}: ${v.reason}`),
    ...(note ? [`  ${note}`] : []),
  ].join("\n");
}

export function renderOversightMembers(members: readonly OversightMember[]): string {
  return [
    "Oversight Board Members:",
    ...members.map((m) => `  - ${m.id} (${m.role}, weight=${m.weight})`),
  ].join("\n");
}

export function renderOversightStats(reviews: readonly OversightReviewRecord[]): string {
  const count = (status: OversightVerdict) => reviews.filter((r) => r.status === status).length;
  return [
    "Oversight Board Statistics:",
    `  Total Reviews: ${reviews.length}`,
    `  Approved:      ${count("approved")}`,
    `  Rejected:      ${count("rejected")}`,
    `  Split:         ${count("deadlock")}`,
    `  Pending:       ${count("pending")}`,
  ].join("\n");
}

export function renderOversightHistory(reviews: readonly OversightReviewRecord[]): string {
  if (reviews.length === 0) return "No reviews found in oversight history.";
  return [
    "Oversight Review History:",
    ...reviews.map((r) => `  - [${r.id}] PR #${r.pr} (${r.status}): ${r.description}`),
  ].join("\n");
}
