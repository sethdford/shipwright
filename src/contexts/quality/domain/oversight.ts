/**
 * Quality oversight board domain (`shipwright oversight`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

export interface OversightMember {
  readonly id: string;
  readonly role: string;
  readonly weight: number;
}

export interface OversightConfig {
  readonly quorum: number;
  readonly approval_threshold: number;
  readonly auto_escalate_tier2: boolean;
}

export interface OversightReviewRecord {
  readonly id: string;
  readonly pr: string;
  readonly description: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly created_at: string;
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
    "  review --pr <N> --description <T>   Submit a PR for board oversight review",
    "  gate --diff <file> [options]        Evaluate pipeline review/merge gate verdict",
    "  stats                               Show oversight board review statistics",
    "  history                             Show completed oversight review history",
    "  help                                Show this help message",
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

export function buildGateRecord(
  input: OversightGateInput,
  id: string,
  nowIso: string,
): OversightReviewRecord {
  const status = input.rejectIf.trim().length > 0 ? "rejected" : "approved";
  return {
    id,
    pr: "0",
    description: input.description || `Gate review for ${input.diffFile}`,
    status,
    created_at: nowIso,
  };
}

export function parseReviewSubmission(
  args: readonly string[],
  id: string,
  nowIso: string,
): OversightReviewRecord | null {
  let pr = "";
  let description = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--pr" && args[i + 1]) pr = String(args[++i]);
    else if (a === "--description" && args[i + 1]) description = String(args[++i]);
  }
  if (!pr && !description) return null;
  return {
    id,
    pr: pr || "0",
    description: description || `Review for PR #${pr}`,
    status: "pending",
    created_at: nowIso,
  };
}

export function renderOversightMembers(members: readonly OversightMember[]): string {
  return [
    "Oversight Board Members:",
    ...members.map((m) => `  - ${m.id} (${m.role}, weight=${m.weight})`),
  ].join("\n");
}

export function renderOversightStats(reviews: readonly OversightReviewRecord[]): string {
  const approved = reviews.filter((r) => r.status === "approved").length;
  const pending = reviews.filter((r) => r.status === "pending").length;
  return [
    "Oversight Board Statistics:",
    `  Total Reviews: ${reviews.length}`,
    `  Approved:      ${approved}`,
    `  Pending:       ${pending}`,
  ].join("\n");
}

export function renderOversightHistory(reviews: readonly OversightReviewRecord[]): string {
  if (reviews.length === 0) return "No reviews found in oversight history.";
  return [
    "Oversight Review History:",
    ...reviews.map((r) => `  - [${r.id}] PR #${r.pr} (${r.status}): ${r.description}`),
  ].join("\n");
}
