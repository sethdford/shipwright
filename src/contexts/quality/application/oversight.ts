/** Application use case for `shipwright oversight`. */
import {
  buildGateRecord,
  DEFAULT_OVERSIGHT_CONFIG,
  DEFAULT_OVERSIGHT_MEMBERS,
  type OversightConfig,
  type OversightMember,
  type OversightReviewRecord,
  parseGateArgs,
  parseReviewSubmission,
  renderOversightHelp,
  renderOversightHistory,
  renderOversightMembers,
  renderOversightStats,
} from "../domain/oversight";

export interface OversightPort {
  ensureMembersJson(defaultJson: string): Promise<readonly OversightMember[]>;
  ensureConfigJson(defaultJson: string): Promise<OversightConfig>;
  listReviews(): Promise<readonly OversightReviewRecord[]>;
  saveReviewJson(id: string, jsonText: string, record: OversightReviewRecord): Promise<void>;
  fileExists?(path: string): Promise<boolean>;
  nextReviewId(): string;
  nowIso(): string;
}

export interface OversightIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleReview(
  args: readonly string[],
  port: OversightPort,
  io: OversightIO,
): Promise<number> {
  const id = port.nextReviewId();
  const rec = parseReviewSubmission(args, id, port.nowIso());
  if (!rec) {
    io.err("Usage: shipwright oversight review --pr <N> --description <text>");
    return 1;
  }
  await port.saveReviewJson(id, JSON.stringify(rec, null, 2), rec);
  io.out(`Review submitted: ${id} (PR #${rec.pr})`);
  return 0;
}

async function handleGate(
  args: readonly string[],
  port: OversightPort,
  io: OversightIO,
): Promise<number> {
  const parsed = parseGateArgs(args);
  if (parsed.help) {
    io.out("Usage: oversight gate --diff <file> [--description <text>] [--reject-if <reason>]");
    io.out("Outputs verdict: approved | rejected | deadlock | pending");
    return 0;
  }
  if (parsed.error) {
    io.err(parsed.error);
    return 1;
  }
  const exists =
    parsed.diffFile && port.fileExists ? await port.fileExists(parsed.diffFile) : false;
  if (!parsed.diffFile || !exists) {
    io.err("Provide --diff <file> (must exist)");
    return 1;
  }
  await port.ensureConfigJson(JSON.stringify(DEFAULT_OVERSIGHT_CONFIG, null, 2));
  await port.ensureMembersJson(JSON.stringify(DEFAULT_OVERSIGHT_MEMBERS, null, 2));
  const id = port.nextReviewId();
  const rec = buildGateRecord(parsed, id, port.nowIso());
  await port.saveReviewJson(id, JSON.stringify(rec, null, 2), rec);
  io.out(rec.status);
  return rec.status === "rejected" ? 1 : 0;
}

export async function runOversight(
  args: readonly string[],
  port: OversightPort,
  io: OversightIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderOversightHelp());
    return 0;
  }
  if (sub === "members") {
    const members = await port.ensureMembersJson(
      JSON.stringify(DEFAULT_OVERSIGHT_MEMBERS, null, 2),
    );
    io.out(renderOversightMembers(members));
    return 0;
  }
  if (sub === "config") {
    const cfg = await port.ensureConfigJson(JSON.stringify(DEFAULT_OVERSIGHT_CONFIG, null, 2));
    io.out(JSON.stringify(cfg, null, 2));
    return 0;
  }
  if (sub === "stats") {
    io.out(renderOversightStats(await port.listReviews()));
    return 0;
  }
  if (sub === "history") {
    io.out(renderOversightHistory(await port.listReviews()));
    return 0;
  }
  if (sub === "review") return handleReview(args.slice(1), port, io);
  if (sub === "gate") return handleGate(args.slice(1), port, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
