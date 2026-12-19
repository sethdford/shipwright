/** WebSocket client tracking, file watcher, and periodic push hub for dashboard/server.ts. */
import { existsSync, type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import type { FleetState, ServerDbApi } from "../types/server.js";

const WS_OPEN = 1;
type Socket = import("bun").ServerWebSocket<unknown>;

interface WsHubState {
  wsClients: Set<Socket>;
  eventClients: Set<Socket>;
  lastBroadcastEventId: number;
  lastPushedJson: string;
  watcher: FSWatcher | null;
}

export interface WsHubOptions {
  home: string;
  getFleetState: () => FleetState;
  checkAndNotifyNewEvents: () => void;
  db: ServerDbApi;
}

function safeSend(ws: Socket, payload: string, clients: Set<Socket>): void {
  if (ws.readyState !== WS_OPEN) {
    clients.delete(ws);
    return;
  }
  try {
    ws.send(payload);
  } catch {
    clients.delete(ws);
  }
}

function broadcastState(state: WsHubState, fleet: FleetState): void {
  const payload = JSON.stringify(fleet);
  for (const ws of [...state.wsClients]) safeSend(ws, payload, state.wsClients);
}

function broadcastEvents(state: WsHubState, db: ServerDbApi): void {
  if (state.eventClients.size === 0 || !db.getDb()) return;
  try {
    const fresh = db.queryEventsByIdGreaterThan(state.lastBroadcastEventId, 100);
    if (fresh.length === 0) return;
    const msg = JSON.stringify({ type: "events", data: fresh });
    for (const ws of [...state.eventClients]) safeSend(ws, msg, state.eventClients);
    const lastId = (fresh[fresh.length - 1]?.id as number) | 0;
    if (lastId > 0) state.lastBroadcastEventId = lastId;
  } catch {
    /* non-fatal */
  }
}

function attachWatcher(state: WsHubState, opts: WsHubOptions): void {
  const watchDir = join(opts.home, ".shipwright");
  if (!existsSync(watchDir)) return;
  try {
    state.watcher = watch(watchDir, (_event, filename) => {
      if (filename !== "events.jsonl" && filename !== "daemon-state.json") return;
      if (state.wsClients.size > 0) broadcastState(state, opts.getFleetState());
      if (filename === "events.jsonl") {
        opts.checkAndNotifyNewEvents();
        broadcastEvents(state, opts.db);
      }
    });
  } catch {
    /* fallback to interval-only */
  }
}

function runPeriodicPush(state: WsHubState, opts: WsHubOptions): void {
  if (state.wsClients.size > 0) {
    const fleet = opts.getFleetState();
    const json = JSON.stringify(fleet);
    if (json !== state.lastPushedJson) {
      state.lastPushedJson = json;
      broadcastState(state, fleet);
    }
  }
  if (state.eventClients.size > 0) broadcastEvents(state, opts.db);
}

function closeAllSockets(clients: Set<Socket>): void {
  for (const ws of clients) {
    try { ws.close(1001, "Server shutting down"); } catch { /* ignore */ }
  }
  clients.clear();
}

export interface WsHub {
  readonly wsClients: Set<Socket>;
  readonly eventClients: Set<Socket>;
  isWatcherActive(): boolean;
  broadcastFleetUpdate(): void;
  startEventsWatcher(): void;
  periodicPush(): void;
  openSocket(ws: Socket): void;
  closeSocket(ws: Socket): void;
  shutdown(): void;
}

export function createWsHub(opts: WsHubOptions): WsHub {
  const state: WsHubState = {
    wsClients: new Set<Socket>(),
    eventClients: new Set<Socket>(),
    lastBroadcastEventId: 0,
    lastPushedJson: "",
    watcher: null,
  };
  return {
    wsClients: state.wsClients,
    eventClients: state.eventClients,
    isWatcherActive: () => state.watcher !== null,
    broadcastFleetUpdate: () => { if (state.wsClients.size > 0) broadcastState(state, opts.getFleetState()); },
    startEventsWatcher: () => attachWatcher(state, opts),
    periodicPush: () => runPeriodicPush(state, opts),
    openSocket: (ws) => {
      const data = ws.data as { type?: string } | undefined;
      if (data?.type === "events") {
        state.eventClients.add(ws);
        return;
      }
      state.wsClients.add(ws);
      setTimeout(() => {
        if (state.wsClients.has(ws)) safeSend(ws, JSON.stringify(opts.getFleetState()), state.wsClients);
      }, 0);
    },
    closeSocket: (ws) => {
      state.wsClients.delete(ws);
      state.eventClients.delete(ws);
    },
    shutdown: () => {
      state.watcher?.close();
      closeAllSockets(state.wsClients);
      closeAllSockets(state.eventClients);
    },
  };
}
