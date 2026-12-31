/** Pure domain logic for `shipwright connect` (dashboard sync & team join). */

export type ConnectCommand =
  | {
      readonly kind: "start";
      readonly urlFlag: string | null;
      readonly warnings: readonly string[];
    }
  | { readonly kind: "stop" }
  | { readonly kind: "status" }
  | {
      readonly kind: "join";
      readonly urlFlag: string | null;
      readonly tokenFile: string | null;
      readonly warnings: readonly string[];
    }
  | {
      readonly kind: "heartbeat-worker";
      readonly url: string;
      readonly developerId: string;
      readonly machineName: string;
    }
  | { readonly kind: "token-arg-error"; readonly reason: "flag" | "positional" }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly raw: string };

export interface TeamConfig {
  readonly dashboard_url: string;
  readonly team_name: string;
  readonly developer_id: string;
  readonly machine_name: string;
  readonly invite_token?: string;
  readonly auto_connect?: boolean;
}

export interface ActiveJobSummary {
  readonly issue: unknown;
  readonly title: string;
  readonly stage: string;
}

export interface ConnectEvent {
  readonly ts?: string;
  readonly [key: string]: unknown;
}

export interface InviteVerifyResponse {
  readonly valid: boolean;
  readonly dashboard_url?: string;
  readonly team_name?: string;
  readonly error?: string;
}

export interface HeartbeatInput {
  readonly developerId: string;
  readonly machineName: string;
  readonly hostname: string;
  readonly platform: string;
  readonly daemonPid: number | null;
  readonly activeJobs: readonly ActiveJobSummary[];
  readonly queued: readonly unknown[];
  readonly events: readonly ConnectEvent[];
  readonly ts: string;
  readonly inviteToken?: string;
}

const TOKEN_RE = /^[A-Za-z0-9-]{8,128}$/;

export function validateInviteToken(raw: string): string | null {
  const cleaned = raw.replace(/\s+/g, "");
  return TOKEN_RE.test(cleaned) ? cleaned : null;
}

export function resolveDashboardUrl(
  flagUrl: string | null | undefined,
  envUrl: string | undefined,
  configUrl: string | undefined,
  defaultPort: number,
): string {
  if (flagUrl?.trim()) return flagUrl.trim();
  if (envUrl?.trim()) return envUrl.trim();
  if (configUrl?.trim()) return configUrl.trim();
  return `http://localhost:${defaultPort}`;
}

/** `URL` alone accepts `ftp://host` and `http:host`, so the `//` form is checked too. */
export function isDashboardUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}

export function resolveDeveloperId(
  envDevId: string | undefined,
  gitUserName: string | null,
  envUser: string | undefined,
): string {
  if (envDevId?.trim()) return envDevId.trim();
  if (gitUserName?.trim()) return gitUserName.trim();
  return envUser?.trim() || "unknown";
}

export function resolveMachineName(envMachine: string | undefined, shortHost: string): string {
  if (envMachine?.trim()) return envMachine.trim();
  return shortHost.trim() || "unknown";
}

function parseStartArgs(args: readonly string[]): ConnectCommand {
  let urlFlag: string | null = null;
  const warnings: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h") return { kind: "help" };
    if (a === "--url") {
      urlFlag = args[i + 1] ?? "";
      i++;
    } else if (a.startsWith("--url=")) {
      urlFlag = a.slice("--url=".length);
    } else {
      warnings.push(`Unknown option: ${a}`);
    }
  }
  return { kind: "start", urlFlag, warnings };
}

function parseJoinArgs(args: readonly string[]): ConnectCommand {
  let urlFlag: string | null = null;
  let tokenFile: string | null = null;
  const warnings: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h") return { kind: "help" };
    if (a === "--token" || a.startsWith("--token=")) {
      return { kind: "token-arg-error", reason: "flag" };
    }
    if (a === "--url") {
      urlFlag = args[i + 1] ?? "";
      i++;
    } else if (a.startsWith("--url=")) {
      urlFlag = a.slice("--url=".length);
    } else if (a === "--token-file") {
      tokenFile = args[i + 1] ?? "";
      i++;
    } else if (a.startsWith("--token-file=")) {
      tokenFile = a.slice("--token-file=".length);
    } else if (a.startsWith("-")) {
      warnings.push(`Unknown flag: ${a}`);
    } else {
      return { kind: "token-arg-error", reason: "positional" };
    }
  }
  return { kind: "join", urlFlag, tokenFile, warnings };
}

function parseWorkerArgs(args: readonly string[]): ConnectCommand {
  let url = "";
  let developerId = "";
  let machineName = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--url") url = args[++i] ?? "";
    else if (a === "--developer") developerId = args[++i] ?? "";
    else if (a === "--machine") machineName = args[++i] ?? "";
  }
  return { kind: "heartbeat-worker", url, developerId, machineName };
}

export function parseConnectArgs(args: readonly string[]): ConnectCommand {
  const sub = args[0] ?? "help";
  const rest = args.slice(1);
  switch (sub) {
    case "start":
      return parseStartArgs(rest);
    case "stop":
      return { kind: "stop" };
    case "status":
      return { kind: "status" };
    case "join":
      return parseJoinArgs(rest);
    case "_heartbeat":
      return parseWorkerArgs(rest);
    case "help":
    case "--help":
    case "-h":
      return { kind: "help" };
    default:
      return { kind: "unknown", raw: sub };
  }
}

export function buildHeartbeatPayloadJson(input: HeartbeatInput): string {
  const body: Record<string, unknown> = {
    developer_id: input.developerId,
    machine_name: input.machineName,
    hostname: input.hostname,
    platform: input.platform,
    daemon_running: input.daemonPid !== null,
    daemon_pid: input.daemonPid,
    active_jobs: input.activeJobs,
    queued: input.queued,
    events: input.events,
    ts: input.ts,
  };
  if (input.inviteToken) body.invite_token = input.inviteToken;
  return JSON.stringify(body);
}

export function buildDisconnectPayloadJson(developerId: string, machineName: string): string {
  return JSON.stringify({ developer_id: developerId, machine_name: machineName });
}

export function serializeTeamConfig(config: TeamConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function parseTeamConfig(raw: string): TeamConfig | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    return {
      dashboard_url: typeof obj.dashboard_url === "string" ? obj.dashboard_url : "",
      team_name: typeof obj.team_name === "string" ? obj.team_name : "",
      developer_id: typeof obj.developer_id === "string" ? obj.developer_id : "",
      machine_name: typeof obj.machine_name === "string" ? obj.machine_name : "",
      invite_token: typeof obj.invite_token === "string" ? obj.invite_token : undefined,
      auto_connect: typeof obj.auto_connect === "boolean" ? obj.auto_connect : true,
    };
  } catch {
    return null;
  }
}

export function parseInviteVerifyResponse(raw: string): InviteVerifyResponse | null {
  if (!raw.trim()) return null;
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    return {
      valid: obj.valid === true,
      dashboard_url: typeof obj.dashboard_url === "string" ? obj.dashboard_url : undefined,
      team_name: typeof obj.team_name === "string" ? obj.team_name : undefined,
      error: typeof obj.error === "string" ? obj.error : undefined,
    };
  } catch {
    return null;
  }
}

/** The events after `lastTs`; the first time only the last ones, not the whole history. */
export function selectNewEvents(
  history: readonly ConnectEvent[],
  lastTs: string | null,
): { readonly events: readonly ConnectEvent[]; readonly latestTs: string | null } {
  const events = lastTs
    ? history.filter((ev) => ev.ts !== undefined && ev.ts > lastTs)
    : history.slice(-20);
  return { events, latestTs: events.at(-1)?.ts || lastTs };
}

export function nextBackoffSeconds(current: number, max = 30): number {
  return Math.min(current * 2, max);
}
