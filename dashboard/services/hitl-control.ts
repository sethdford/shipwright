import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DaemonEvent } from "../types/index.js";
import { type IssueRef, issueLabel, parseIssueRef } from "./issue-ref.js";

export type HitlActionKind = "approve" | "request_changes" | "rollback_canary" | "kill_switch";

export interface HitlActionRecord {
  readonly id: string;
  readonly action: HitlActionKind;
  readonly issue?: IssueRef;
  readonly reason: string;
  readonly actor: string;
  readonly recordedAt: string;
  /** `suggested`: a monitor asks a person to do it. Nothing was done. */
  readonly status: "done" | "refused" | "recorded" | "suggested";
  /** What the action did, or why it did nothing. */
  readonly outcome?: string;
}

export interface HitlRequest {
  readonly action: HitlActionKind;
  readonly issue?: IssueRef;
  readonly reason: string;
  readonly actor: string;
}

const VALID_ACTIONS = new Set<HitlActionKind>([
  "approve",
  "request_changes",
  "rollback_canary",
  "kill_switch",
]);

function hitlLogPath(home: string): string {
  return join(home, ".shipwright", "hitl-actions.jsonl");
}

export function validateHitlRequest(body: unknown): ({ ok: true } & HitlRequest) | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "JSON body required" };
  const raw = body as Record<string, unknown>;
  const action = String(raw.action ?? "") as HitlActionKind;
  if (!VALID_ACTIONS.has(action)) {
    return { ok: false, error: `Invalid action; expected one of: ${[...VALID_ACTIONS].join(", ")}` };
  }
  const issueVal = raw.issue;
  let issue: IssueRef | undefined;
  if (issueVal !== undefined && issueVal !== null && issueVal !== "") {
    const ref = parseIssueRef(issueVal);
    if (!ref) return { ok: false, error: "issue must be a positive integer, or owner/name#5" };
    issue = ref;
  }
  const reason = String(raw.reason ?? "").trim().slice(0, 400);
  if (reason.length === 0) return { ok: false, error: "reason is required" };
  const actor = String(raw.actor ?? "operator").trim().replace(/[^\w.@:-]/g, "").slice(0, 64) || "operator";
  return { ok: true, action, issue, reason, actor };
}

export function recordHitlAction(
  home: string,
  input: HitlRequest & Pick<HitlActionRecord, "status" | "outcome">,
): HitlActionRecord {
  const rec: HitlActionRecord = {
    id: `hitl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    action: input.action,
    issue: input.issue,
    reason: input.reason,
    actor: input.actor,
    recordedAt: new Date().toISOString(),
    status: input.status,
    ...(input.outcome ? { outcome: input.outcome } : {}),
  };
  const file = hitlLogPath(home);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(rec)}\n`, "utf8");
  return rec;
}

export function listHitlActions(home: string, limit = 25): HitlActionRecord[] {
  const file = hitlLogPath(home);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  const out: HitlActionRecord[] = [];
  for (const line of lines.slice(-Math.max(1, limit))) {
    try {
      out.push(JSON.parse(line) as HitlActionRecord);
    } catch {
      /* ignore malformed line */
    }
  }
  return out.reverse();
}

export interface TraceStreamFrame {
  readonly kind: "trace" | "hitl" | "heartbeat";
  readonly ts: string;
  readonly summary: string;
  readonly data?: Record<string, unknown>;
}

function readRecentTraceFrames(home: string, events: readonly DaemonEvent[]): TraceStreamFrame[] {
  const frames: TraceStreamFrame[] = [];
  for (const ev of events.slice(-8)) {
    frames.push({
      kind: "trace",
      ts: ev.ts ?? new Date().toISOString(),
      summary: `${ev.type}${ev.stage ? ` (${ev.stage})` : ""}${ev.issue ? ` ${issueLabel(ev.issue)}` : ""}`,
      data: { ...ev },
    });
  }
  for (const h of listHitlActions(home, 3)) {
    frames.push({
      kind: "hitl",
      ts: h.recordedAt,
      summary: `HITL ${h.action}${h.issue ? ` ${issueLabel(h.issue)}` : ""} (${h.status}): ${h.outcome ?? h.reason}`,
      data: h as unknown as Record<string, unknown>,
    });
  }
  if (frames.length === 0) {
    frames.push({
      kind: "heartbeat",
      ts: new Date().toISOString(),
      summary: "Frontier trace stream active — awaiting agent spans",
    });
  }
  return frames;
}

export function createTraceStreamResponse(
  home: string,
  events: readonly DaemonEvent[],
  once = false,
  extraHeaders: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of readRecentTraceFrames(home, events)) {
        controller.enqueue(encoder.encode(`event: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`));
      }
      if (once) {
        controller.close();
        return;
      }
      timer = setInterval(() => {
        const hb: TraceStreamFrame = { kind: "heartbeat", ts: new Date().toISOString(), summary: "heartbeat" };
        try {
          controller.enqueue(encoder.encode(`event: heartbeat\ndata: ${JSON.stringify(hb)}\n\n`));
        } catch {
          if (timer) clearInterval(timer);
        }
      }, 15_000);
    },
    cancel() {
      if (timer) clearInterval(timer);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      Connection: "keep-alive",
      ...extraHeaders,
    },
  });
}
