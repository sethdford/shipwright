export function renderHitlAndTraceCard(): string {
  return (
    `<div class="frontier-card frontier-wide" data-hitl-panel="1">` +
      `<div class="frontier-card-head"><h3>Interactive HITL Governance &amp; Live Agent Trace</h3>` +
      `<span class="frontier-pill" data-tone="ok" id="hitl-stream-badge">SSE Live</span></div>` +
      `<div class="a2a-controls">` +
      `<input id="hitl-issue-input" type="text" placeholder="Issue #" aria-label="Issue, such as 5 or owner/name#5" style="width:92px" />` +
      `<input id="hitl-reason-input" type="text" placeholder="Reason, or the change you ask for" aria-label="Reason, or the change you ask for" style="flex:1;min-width:160px" />` +
      `<button type="button" class="btn-primary" data-hitl-action="approve">Approve</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="request_changes">Request Changes</button>` +
      `<button type="button" class="btn-secondary" data-hitl-action="rollback_canary">Rollback Canary</button>` +
      `<button type="button" class="btn-danger" data-hitl-action="kill_switch">Kill Switch</button>` +
      `</div><pre id="hitl-trace-output" class="frontier-code">Connecting to /api/frontier/trace-stream…</pre></div>`
  );
}

function appendTraceLine(out: HTMLElement, line: string): void {
  const prev = out.textContent?.startsWith("Connecting") ? "" : `${out.textContent ?? ""}\n`;
  const lines = `${prev}${line}`.trim().split("\n").slice(-8);
  out.textContent = lines.join("\n");
}

function wireHitlButtons(root: HTMLElement, out: HTMLElement): void {
  const issueEl = root.querySelector<HTMLInputElement>("#hitl-issue-input");
  const reasonEl = root.querySelector<HTMLInputElement>("#hitl-reason-input");
  for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>("[data-hitl-action]"))) {
    btn.addEventListener("click", () => {
      const action = btn.getAttribute("data-hitl-action") || "approve";
      // The brake in the header asks first, and is the one place that releases what it stopped.
      if (action === "kill_switch") return document.getElementById("emergency-brake")?.click();
      const typed = (reasonEl?.value || "").trim();
      if (action === "request_changes" && !typed) return appendTraceLine(out, "[HITL] Write the change you ask for first");
      const reason = typed || `Operator clicked ${action}`;
      const issue = issueEl?.value.trim() || undefined;
      fetch("/api/frontier/hitl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, issue, reason }),
      })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return (await r.json()) as Record<string, unknown>;
        })
        .then((res: Record<string, unknown>) => {
          appendTraceLine(out, `[HITL] ${String(res.action ?? action)} → ${String(res.outcome ?? res.error ?? res.status)}`);
        })
        .catch((err: unknown) => {
          appendTraceLine(out, `[HITL error] ${String(err)}`);
        });
    });
  }
}

let activeTraceSource: EventSource | null = null;

export function closeHitlStream(): void {
  if (activeTraceSource) {
    activeTraceSource.close();
    activeTraceSource = null;
  }
}

function setStreamBadge(badge: HTMLElement | null, tone: string, text: string): void {
  if (!badge) return;
  badge.setAttribute("data-tone", tone);
  badge.textContent = text;
}

export function wireHitlAndTracePanel(root: HTMLElement): void {
  const out = root.querySelector<HTMLElement>("#hitl-trace-output");
  if (!out) return;
  wireHitlButtons(root, out);
  closeHitlStream();
  const badge = root.querySelector<HTMLElement>("#hitl-stream-badge");
  if (typeof EventSource === "function") {
    try {
      const es = new EventSource("/api/frontier/trace-stream");
      activeTraceSource = es;
      const onMsg = (ev: MessageEvent) => {
        setStreamBadge(badge, "ok", "SSE Live");
        try {
          const frame = JSON.parse(String(ev.data)) as { ts?: string; summary?: string };
          appendTraceLine(out, `${frame.ts?.slice(11, 19) ?? ""} ${frame.summary ?? ""}`.trim());
        } catch {
          appendTraceLine(out, String(ev.data));
        }
      };
      es.onerror = () => setStreamBadge(badge, "warn", "SSE Reconnecting");
      es.addEventListener("trace", onMsg as EventListener);
      es.addEventListener("hitl", onMsg as EventListener);
      es.addEventListener("heartbeat", onMsg as EventListener);
      return;
    } catch {
      /* fallback below */
    }
  }
  setStreamBadge(badge, "muted", "SSE Unavailable");
  out.textContent = "Trace stream ready (EventSource unavailable in this environment).";
}
