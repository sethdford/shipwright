// Global state store with typed subscriptions

import type {
  AlertInfo,
  CostBreakdown,
  DaemonConfig,
  FleetState,
  InsightsData,
  JoinToken,
  MachineInfo,
  MetricsData,
  PipelineDetail,
  TabId,
  TeamActivityEvent,
  TeamData,
  UserInfo,
} from "../types/api";

export interface AppState {
  connected: boolean;
  connectedAt: number | null;
  fleetState: FleetState | null;
  activeTab: TabId;
  selectedPipelineIssue: number | null;
  pipelineDetail: PipelineDetail | null;
  pipelineFilter: string;
  activityFilter: string;
  activityIssueFilter: string;
  activityEvents: Array<Record<string, unknown>>;
  activityOffset: number;
  activityHasMore: boolean;
  metricsCache: MetricsData | null;
  insightsCache: InsightsData | null;
  machinesCache: MachineInfo[] | null;
  joinTokensCache: JoinToken[] | null;
  costBreakdownCache: CostBreakdown | null;
  alertsCache: AlertInfo[] | null;
  alertDismissed: boolean;
  teamCache: TeamData | null;
  teamActivityCache: TeamActivityEvent[] | null;
  daemonConfig: DaemonConfig | null;
  currentUser: UserInfo | null;
  selectedIssues: Record<string, boolean>;
  firstRender: boolean;
}

const initialState: AppState = {
  connected: false,
  connectedAt: null,
  fleetState: null,
  activeTab: "overview",
  selectedPipelineIssue: null,
  pipelineDetail: null,
  pipelineFilter: "all",
  activityFilter: "all",
  activityIssueFilter: "",
  activityEvents: [],
  activityOffset: 0,
  activityHasMore: false,
  metricsCache: null,
  insightsCache: null,
  machinesCache: null,
  joinTokensCache: null,
  costBreakdownCache: null,
  alertsCache: null,
  alertDismissed: false,
  teamCache: null,
  teamActivityCache: null,
  daemonConfig: null,
  currentUser: null,
  selectedIssues: {},
  firstRender: true,
};

type Listener<K extends keyof AppState> = (
  value: AppState[K],
  prev: AppState[K],
) => void;
type UnknownListener = (value: unknown, prev: unknown) => void;
type AnyListener = (state: AppState) => void;

function assignStateKey<K extends keyof AppState>(target: AppState, key: K, value: AppState[K]): void {
  target[key] = value;
}

class Store {
  private state: AppState;
  private listeners: Map<keyof AppState, Set<UnknownListener>> = new Map();
  private globalListeners: Set<AnyListener> = new Set();

  constructor() {
    this.state = { ...initialState };
  }

  get<K extends keyof AppState>(key: K): AppState[K] {
    return this.state[key];
  }

  getState(): Readonly<AppState> {
    return this.state;
  }

  set<K extends keyof AppState>(key: K, value: AppState[K]): void {
    const prev = this.state[key];
    if (prev === value) return;
    this.state = { ...this.state, [key]: value };
    const keyListeners = this.listeners.get(key);
    if (keyListeners) {
      keyListeners.forEach((fn) => { fn(value, prev); });
    }
    this.globalListeners.forEach((fn) => { fn(this.state); });
  }

  update(partial: Partial<AppState>): void {
    const keys = Object.keys(partial) as Array<keyof AppState>;
    let changed = false;
    const prevState = this.state;
    const nextState = { ...this.state };
    for (const key of keys) {
      if (nextState[key] !== partial[key]) {
        assignStateKey(nextState, key, partial[key] as AppState[typeof key]);
        changed = true;
      }
    }
    if (!changed) return;
    this.state = nextState;
    for (const key of keys) {
      if (prevState[key] !== this.state[key]) {
        const keyListeners = this.listeners.get(key);
        if (keyListeners) {
          keyListeners.forEach((fn) => { fn(this.state[key], prevState[key]); });
        }
      }
    }
    this.globalListeners.forEach((fn) => { fn(this.state); });
  }

  subscribe<K extends keyof AppState>(key: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const wrapped: UnknownListener = (v, p) => fn(v as AppState[K], p as AppState[K]);
    set.add(wrapped);
    return () => {
      this.listeners.get(key)?.delete(wrapped);
    };
  }

  onAny(fn: AnyListener): () => void {
    this.globalListeners.add(fn);
    return () => {
      this.globalListeners.delete(fn);
    };
  }
}

export const store = new Store();
