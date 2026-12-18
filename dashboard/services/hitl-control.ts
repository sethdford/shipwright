import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type HitlActionKind = "approve" | "request_changes" | "rollback_canary" | "kill_switch";

export interface HitlActionRecord {
  readonly id: string;
  readonly action: HitlActionKind;
  readonly issue?: number;
  readonly reason: string;
  readonly actor: string;
  readonly recordedAt: string;
  readonly status: "recorded";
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

export function validateHitlRequest(body: unknown): {
  ok: true;
  action: HitlActionKind;
  issue?: number;
  reason: string;
  actor: string;
} | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "JSON body required" };
  const raw = body as Record<string, unknown>;
  const action = String(raw.action ?? "") as HitlActionKind;
  if (!VALID_ACTIONS.has(action)) {
    return { ok: false, error: `Invalid action; expected one of: ${[...VALID_ACTIONS].join(", ")}` };
  }
  const issueVal = raw.issue;
  let issue: number | undefined;
  if (issueVal !== undefined && issueVal !== null && issueVal !== "") {
    const n = Number(issueVal);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, error: "issue must be a positive integer" };
    issue = n;
  }
  const reason = String(raw.reason ?? "").trim().slice(0, 400);
  if (reason.length === 0) return { ok: false, error: "reason is required" };
  const actor = String(raw.actor ?? "operator").trim().replace(/[^\w.@:-]/g, "").slice(0, 64) || "operator";
  return { ok: true, action, issue, reason, actor };
}

export function recordHitlAction(
  home: string,
  input: { action: HitlActionKind; issue?: number; reason: string; actor: string },
): HitlActionRecord {
  const rec: HitlActionRecord = {
    id: `hitl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    action: input.action,
    issue: input.issue,
    reason: input.reason,
    actor: input.actor,
    recordedAt: new Date().toISOString(),
    status: "recorded",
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

function readRecentTraceFrames(home: string): TraceStreamFrame[] {
  const frames: TraceStreamFrame[] = [];
  const eventsFile = join(home, ".shipwright", "events.jsonl");
  if (existsSync(eventsFile)) {
    const lines = readFileSync(eventsFile, "utf8").trim().split("\n").filter(Boolean).slice(-8);
    for (const line of lines) {
      try {
        const ev = JSON.parse(line) as Record<string, unknown>;
        frames.push({
          kind: "trace",
          ts: String(ev.ts ?? new Date().toISOString()),
          summary: `${String(ev.type ?? "event")}${ev.stage ? ` (${String(ev.stage)})` : ""}${ev.issue ? ` #${String(ev.issue)}` : ""}`,
          data: ev,
        });
      } catch {
        /* skip */
      }
    }
  }
  for (const h of listHitlActions(home, 3)) {
    frames.push({
      kind: "hitl",
      ts: h.recordedAt,
      summary: `HITL ${h.action}${h.issue ? ` #${h.issue}` : ""}: ${h.reason}`,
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
  once = false,
  extraHeaders: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of readRecentTraceFrames(home)) {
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
