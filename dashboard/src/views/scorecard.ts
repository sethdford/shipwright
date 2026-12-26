/** One scorecard on the dashboard: its frame, its tiles, and filling both from its address. */
import { escapeHtml } from "../core/helpers";

type Data = Record<string, unknown>;

/** The id of an element and the HTML it holds until the answer comes. */
type Slot = readonly [id: string, waiting: string];

export interface ScorecardFrame {
  /** The data attribute that marks the card. */
  readonly attr: string;
  readonly title: string;
  readonly badge: Slot;
  readonly bar?: Slot;
  readonly grid: Slot;
}

/** Titles and waiting texts are our own HTML, not data. */
export function renderScorecard({ attr, title, badge, bar, grid }: ScorecardFrame): string {
  const barHtml = bar
    ? `<div id="${bar[0]}" class="frontier-meta" style="margin-top:6px;font-size:12px">${bar[1]}</div>`
    : "";
  return (
    `<div class="frontier-card frontier-wide" ${attr}="1">` +
    `<div class="frontier-card-head"><h3>${title}</h3>` +
    `<span class="frontier-pill" data-tone="ok" id="${badge[0]}">${badge[1]}</span></div>${barHtml}` +
    `<div id="${grid[0]}" class="frontier-meta" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px;margin-top:8px">${grid[1]}</div></div>`
  );
}

/** What a version's card can claim: how many commands it ships, and when one last left a record. */
export function engineBadge(data: Data, fallbackVersion: string): string {
  const version = String(data.version ?? fallbackVersion);
  const count = `v${version} · ${String(data.totalEngines ?? 0)} commands`;
  if (typeof data.telemetry !== "object" || data.telemetry === null) return count;
  const at = (data.telemetry as Data).lastUpdatedAt;
  return `${count} · ${typeof at === "string" ? `last used ${at.slice(0, 10)}` : "not used yet"}`;
}

function renderTile(tile: Data, showCommand: boolean): string {
  const label = escapeHtml(String(tile.label ?? tile.name ?? ""));
  const detail = escapeHtml(String(tile.detail ?? ""));
  const isActive = tile.status === "active";
  const color = isActive ? "var(--ok,#4ade80)" : "var(--text-muted,#94a3b8)";
  const command =
    showCommand && tile.command
      ? `<code style="font-size:10px;opacity:0.8">${escapeHtml(String(tile.command))}</code>`
      : "";
  return (
    `<div style="display:flex;flex-direction:column;gap:3px;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2,rgba(255,255,255,0.03))">` +
    `<span style="font-size:12px;font-weight:600;color:${color}">${isActive ? "✓" : "○"} ${label}</span>` +
    `${command}<span style="font-size:11px;color:var(--text-muted);line-height:1.35">${detail}</span></div>`
  );
}

export interface ScorecardSource {
  readonly url: string;
  readonly ids: { readonly badge: string; readonly bar?: string; readonly grid: string };
  readonly badge: (data: Data) => string;
  readonly bar?: (data: Data) => string;
  /** The list in the answer that becomes the tiles. */
  readonly tiles: "engines" | "pillars";
  /** Whether a tile shows the command that it is about. */
  readonly commands?: boolean;
}

/** Fills the card from its address. Without an answer the waiting text stays. */
export function hydrateScorecard(root: HTMLElement, card: ScorecardSource): void {
  const find = (id?: string) => (id ? root.querySelector<HTMLElement>(`#${id}`) : null);
  const grid = find(card.ids.grid);
  if (!grid || typeof fetch !== "function") return;
  const fill = (data: Data | null) => {
    if (!data) return;
    const badge = find(card.ids.badge);
    const bar = find(card.ids.bar);
    if (badge) badge.textContent = card.badge(data);
    if (bar && card.bar) bar.textContent = card.bar(data);
    const tiles = Array.isArray(data[card.tiles]) ? (data[card.tiles] as Data[]) : [];
    grid.innerHTML = tiles.map((tile) => renderTile(tile, card.commands === true)).join("");
  };
  fetch(card.url)
    .then((r) => (r.ok ? r.json() : null))
    .then(fill)
    .catch(() => {
      const badge = find(card.ids.badge);
      if (badge) badge.textContent = "Unavailable";
    });
}
