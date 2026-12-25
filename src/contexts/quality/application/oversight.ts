/** Application use case for `shipwright oversight`. */
import type { AdapterError, AgentRunner } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import {
  type Board,
  DEFAULT_OVERSIGHT_CONFIG,
  DEFAULT_OVERSIGHT_MEMBERS,
  type OversightReviewRecord,
  parseGateArgs,
  parseReviewArgs,
  readBoard,
  renderOversightHelp,
  renderOversightHistory,
  renderOversightMembers,
  renderOversightStats,
  renderVerdict,
} from "../domain/oversight";
import { askBoard, type BoardDecision, type Change } from "./oversight-board";

export interface OversightPort {
  readonly agent: Pick<AgentRunner, "decide">;
  /** The text of a settings file of the board, which is made when it is not there yet. */
  settings(name: "members.json" | "config.json", otherwise: string): Promise<string>;
  prDiff(pr: string): Promise<Result<string, AdapterError>>;
  readText(path: string): Promise<string | null>;
  listReviews(): Promise<readonly OversightReviewRecord[]>;
  saveReviewJson(id: string, jsonText: string, record: OversightReviewRecord): Promise<void>;
  nextReviewId(): string;
  nowIso(): string;
}

export interface OversightIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function boardOf(port: OversightPort, io: OversightIO): Promise<Board | null> {
  const text = (value: unknown) => JSON.stringify(value, null, 2);
  const members = await port.settings("members.json", text(DEFAULT_OVERSIGHT_MEMBERS));
  const config = await port.settings("config.json", text(DEFAULT_OVERSIGHT_CONFIG));
  const board = readBoard(members, config);
  if (typeof board !== "string") return board;
  io.err(`The board's settings in ~/.shipwright/oversight are wrong: ${board}`);
  return null;
}

async function record(
  port: OversightPort,
  pr: string,
  description: string,
  { verdict: status, votes, note }: BoardDecision,
): Promise<OversightReviewRecord> {
  const id = port.nextReviewId();
  const said = { votes, ...(note ? { note } : {}) };
  const rec = { id, pr, description, status, created_at: port.nowIso(), ...said };
  await port.saveReviewJson(id, JSON.stringify(rec, null, 2), rec);
  return rec;
}

async function handleReview(
  args: readonly string[],
  port: OversightPort,
  io: OversightIO,
): Promise<number> {
  const request = parseReviewArgs(args);
  if (!request) {
    io.err("Usage: shipwright oversight review --pr <N> [--description <text>]");
    return 1;
  }
  const { pr, description } = request;
  const board = await boardOf(port, io);
  if (!board) return 1;
  const diff = await port.prDiff(pr);
  if (!diff.ok) {
    io.err(`No diff of PR #${pr}: ${diff.error.message}`);
    return 1;
  }
  const decision = await askBoard(port.agent, board, { description, diff: diff.value });
  const rec = await record(port, pr, description, decision);
  io.out(`PR #${pr}. ${renderVerdict(rec)}`);
  return rec.status === "approved" ? 0 : 1;
}

/** A reason to reject that the caller already has needs no vote. */
const decide = (port: OversightPort, board: Board, change: Change, rejectIf: string) =>
  rejectIf.trim()
    ? Promise.resolve<BoardDecision>({ verdict: "rejected", votes: [], note: rejectIf.trim() })
    : askBoard(port.agent, board, change);

async function handleGate(
  args: readonly string[],
  port: OversightPort,
  io: OversightIO,
): Promise<number> {
  const { diffFile, rejectIf, help, error, ...given } = parseGateArgs(args);
  if (help) {
    io.out("Usage: oversight gate --diff <file> [--description <text>] [--reject-if <reason>]");
    io.out("Outputs verdict: approved | rejected | deadlock | pending");
    return 0;
  }
  if (error) {
    io.err(error);
    return 1;
  }
  const diff = diffFile ? await port.readText(diffFile) : null;
  if (diff === null) {
    io.err("Provide --diff <file> (must exist)");
    return 1;
  }
  const board = await boardOf(port, io);
  if (!board) return 1;
  const description = given.description || `Gate review for ${diffFile}`;
  const decision = await decide(port, board, { description, diff }, rejectIf);
  const rec = await record(port, "0", description, decision);
  io.err(renderVerdict(rec));
  io.out(rec.status);
  return rec.status === "approved" ? 0 : 1;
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
    const board = await boardOf(port, io);
    if (board) io.out(renderOversightMembers(board.members));
    return board ? 0 : 1;
  }
  if (sub === "config") {
    const board = await boardOf(port, io);
    if (board) io.out(JSON.stringify(board.config, null, 2));
    return board ? 0 : 1;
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
