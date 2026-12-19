// Connection state vocabulary and live header status tracker
import { store } from "../core/state";
import { syncDaemonBadgeFromFleet, updateBreakerPill } from "../views/factory-panels";
import { clock } from "./ui/states";

export type ConnState = "connecting" | "live" | "stale" | "reconnecting" | "offline";
export const STALE_MS = 30000;

export interface ConnInputs {
  connected: boolean;
  disconnectedAt: number | null;
  lastDataAt: number | null;
  now: number;
}

export function connectionState(c: ConnInputs): ConnState {
  if (c.connected) {
    if (c.lastDataAt === null) return "connecting";
    return c.now - c.lastDataAt > STALE_MS ? "stale" : "live";
  }
  if (c.disconnectedAt === null) return c.lastDataAt === null ? "connecting" : "reconnecting";
  return c.now - c.disconnectedAt > STALE_MS ? "offline" : "reconnecting";
}

const at = (t: number | null) => (t === null ? "" : clock(new Date(t)));

export function connectionText(state: ConnState, c: ConnInputs): string {
  const age = c.lastDataAt === null ? 0 : Math.max(0, Math.round((c.now - c.lastDataAt) / 1000));
  switch (state) {
    case "live":
      return age < 5 ? "Live \u00b7 just now" : `Live \u00b7 updated ${age}s ago`;
    case "stale":
      return `Stale \u00b7 data from ${at(c.lastDataAt)}`;
    case "offline":
      return `Offline since ${at(c.disconnectedAt)}`;
    case "reconnecting":
      return "Reconnecting";
    default:
      return "Connecting";
  }
}

export function connectionShort(state: ConnState): string {
  return state[0].toUpperCase() + state.slice(1);
}

export function bannerText(state: ConnState, c: ConnInputs): string {
  const head = state === "offline" ? `Offline since ${at(c.disconnectedAt)}` : "Reconnecting";
  const data = c.lastDataAt === null ? "no data yet" : `data from ${at(c.lastDataAt)}`;
  return `${head} \u00b7 ${data}. Actions are off; the emergency brake still works.`;
}

const conn: ConnInputs = { connected: false, disconnectedAt: null, lastDataAt: null, now: 0 };
let announced: ConnState | null = null;

export function isConnectionLive(): boolean {
  conn.now = Date.now();
  return connectionState(conn) === "live";
}

export function setupConnectionStatus(syncActionControls: () => void, drawAlertBanner: () => void): void {
  const render = () => renderConnection(syncActionControls);
  store.subscribe("connected", (connected) => {
    conn.connected = connected;
    conn.disconnectedAt = connected ? null : Date.now();
    render();
  });
  store.subscribe("fleetState", (data) => {
    conn.lastDataAt = Date.now();
    if (data?.breaker) updateBreakerPill(data.breaker);
    if (data?.daemon) syncDaemonBadgeFromFleet(data);
    syncActionControls();
  });
  store.subscribe("currentUser", () => {
    syncActionControls();
    drawAlertBanner();
  });
  store.subscribe("connected", drawAlertBanner);
  render();
  setInterval(render, 1000);
}

function renderConnection(syncActionControls: () => void): void {
  conn.now = Date.now();
  const wsBanner = document.getElementById("offline-banner");
  if (!conn.connected && conn.disconnectedAt === null && wsBanner && wsBanner.style.display !== "none") {
    conn.disconnectedAt = conn.now;
  }
  const state = connectionState(conn);
  const el = document.getElementById("conn");
  const text = document.getElementById("conn-text");
  const short = document.getElementById("conn-short");
  if (el) el.dataset.state = state;
  if (text) text.textContent = connectionText(state, conn);
  if (short) short.textContent = connectionShort(state);
  if (state !== announced) {
    announced = state;
    const live = document.getElementById("conn-live");
    if (live) live.textContent = `Connection: ${connectionShort(state)}`;
  }
  const banner = document.querySelector("#offline-banner > span:nth-child(2)");
  if (banner && !conn.connected) banner.textContent = bannerText(state, conn);
  syncActionControls();
}
