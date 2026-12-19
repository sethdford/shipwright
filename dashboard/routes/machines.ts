import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { CORS_HEADERS } from "../middleware/constants.js";
import type { AgentInfo } from "../services/fleet-readers.js";

export interface MachinesRouteDeps {
  daemonStatePath: string;
  machineHealthFile: string;
  joinTokensFile: string;
  readFileOr: (path: string, fallback: string) => string;
  readMachinesFile: () => { machines: Array<Record<string, unknown>> };
  writeMachinesFile: (data: { machines: Array<Record<string, unknown>> }) => void;
  getMachines: () => unknown;
  getAgents: () => AgentInfo[];
  enrichMachineHealth: (machine: Record<string, unknown>, agents: AgentInfo[]) => unknown;
  validateMachineFields: (body: Record<string, unknown>) => string | null;
  scaleRemoteDaemon: (sshUser: string, host: string, swPath: string, workers: number) => void;
  checkRemoteDaemonHealth: (
    sshUser: string,
    host: string,
    swPath: string,
  ) => { reachable: boolean; daemonRunning: boolean };
  validateDashboardUrl: (raw: string) => string | null;
  joinCommand: (dashboardUrl: string) => string;
  readJoinTokensFile: () => Array<Record<string, unknown>>;
  sanitizeJoinTokenMetadata: (tokens: Array<Record<string, unknown>>) => unknown;
}

function jsonRes(payload: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders, ...CORS_HEADERS },
  });
}

async function handleRegisterMachine(req: Request, deps: MachinesRouteDeps): Promise<Response> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const name = (body.name as string) || "";
    const host = (body.host as string) || "";
    if (!name || !host) return jsonRes({ error: "name and host are required" }, 400);
    const fieldError = deps.validateMachineFields(body);
    if (fieldError) return jsonRes({ error: fieldError }, 400);
    const data = deps.readMachinesFile();
    if (data.machines.some((m) => (m.name as string) === name)) {
      return jsonRes({ error: `Machine "${name}" already exists` }, 409);
    }
    const newMachine: Record<string, unknown> = {
      name,
      host,
      role: (body.role as string) || "worker",
      max_workers: (body.max_workers as number) || 4,
      ssh_user: (body.ssh_user as string) || undefined,
      shipwright_path: (body.shipwright_path as string) || undefined,
      registered_at: new Date().toISOString(),
    };
    data.machines.push(newMachine);
    deps.writeMachinesFile(data);
    return jsonRes(deps.enrichMachineHealth(newMachine, deps.getAgents()));
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

async function handlePatchMachine(
  req: Request,
  pathname: string,
  deps: MachinesRouteDeps,
): Promise<Response> {
  const machineName = decodeURIComponent(pathname.split("/")[3] || "");
  if (!machineName) return jsonRes({ error: "Machine name is required" }, 400);
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const fieldError = deps.validateMachineFields(body);
    if (fieldError) return jsonRes({ error: fieldError }, 400);
    const data = deps.readMachinesFile();
    const idx = data.machines.findIndex((m) => (m.name as string) === machineName);
    if (idx === -1) return jsonRes({ error: `Machine "${machineName}" not found` }, 400);
    const machine = data.machines[idx];
    if (body.max_workers !== undefined) machine.max_workers = body.max_workers;
    if (body.role !== undefined) machine.role = body.role;
    if (body.ssh_user !== undefined) machine.ssh_user = body.ssh_user;
    if (body.shipwright_path !== undefined) machine.shipwright_path = body.shipwright_path;
    if (body.max_workers !== undefined) {
      deps.scaleRemoteDaemon(
        (machine.ssh_user as string) || "",
        (machine.host as string) || "",
        (machine.shipwright_path as string) || "shipwright",
        body.max_workers as number,
      );
    }
    deps.writeMachinesFile(data);
    return jsonRes(deps.enrichMachineHealth(machine, deps.getAgents()));
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

function probeMachineHealth(machine: Record<string, unknown>, deps: MachinesRouteDeps) {
  const mHost = (machine.host as string) || "";
  if (!mHost || mHost === "localhost" || mHost === "127.0.0.1") {
    let daemonRunning = false;
    try {
      const dState = deps.readFileOr(deps.daemonStatePath, "");
      if (dState) daemonRunning = !!JSON.parse(dState).pid;
    } catch { /* ignore */ }
    return { reachable: true, daemonRunning };
  }
  return deps.checkRemoteDaemonHealth(
    (machine.ssh_user as string) || "",
    mHost,
    (machine.shipwright_path as string) || "shipwright",
  );
}

function handleHealthCheck(pathname: string, deps: MachinesRouteDeps): Response {
  const machineName = decodeURIComponent(pathname.split("/")[3] || "");
  try {
    const data = deps.readMachinesFile();
    const machine = data.machines.find((m) => (m.name as string) === machineName);
    if (!machine) return jsonRes({ error: `Machine "${machineName}" not found` }, 400);
    const { reachable, daemonRunning } = probeMachineHealth(machine, deps);
    let healthData: Record<string, Record<string, unknown>> = {};
    try {
      if (existsSync(deps.machineHealthFile)) {
        healthData = JSON.parse(readFileSync(deps.machineHealthFile, "utf-8"));
      }
    } catch { /* ignore */ }
    const nowIso = new Date().toISOString();
    healthData[machineName] = { daemon_running: daemonRunning, reachable, last_check: nowIso };
    const tmp = `${deps.machineHealthFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(healthData, null, 2), "utf-8");
    renameSync(tmp, deps.machineHealthFile);
    return jsonRes({
      machine: deps.enrichMachineHealth(machine, deps.getAgents()),
      reachable,
      daemon_running: daemonRunning,
      checked_at: nowIso,
    });
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

function handleDeleteMachine(pathname: string, deps: MachinesRouteDeps): Response {
  const machineName = decodeURIComponent(pathname.split("/")[3] || "");
  if (!machineName) return jsonRes({ error: "Machine name is required" }, 400);
  try {
    const data = deps.readMachinesFile();
    const idx = data.machines.findIndex((m) => (m.name as string) === machineName);
    if (idx === -1) return jsonRes({ error: `Machine "${machineName}" not found` }, 400);
    data.machines.splice(idx, 1);
    deps.writeMachinesFile(data);
    return jsonRes({ ok: true, removed: machineName });
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

async function handleCreateJoinToken(
  req: Request,
  url: URL,
  deps: MachinesRouteDeps,
): Promise<Response> {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const maxWorkers = (body.max_workers as number) || 4;
    const label = (body.label as string) || "";
    const token = crypto.randomUUID();
    const dashboardUrl = deps.validateDashboardUrl(`${url.protocol}//${url.host}`);
    if (!dashboardUrl) return jsonRes({ error: "invalid dashboard host" }, 400);
    let tokens: Array<Record<string, unknown>> = [];
    try {
      if (existsSync(deps.joinTokensFile)) {
        tokens = JSON.parse(readFileSync(deps.joinTokensFile, "utf-8"));
      }
    } catch { tokens = []; }
    tokens.push({ token, label, max_workers: maxWorkers, created_at: new Date().toISOString(), used: false });
    const tmp = `${deps.joinTokensFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(tokens, null, 2), { encoding: "utf-8", mode: 0o600 });
    renameSync(tmp, deps.joinTokensFile);
    return jsonRes(
      { token, join_url: `${dashboardUrl}/api/join`, join_cmd: deps.joinCommand(dashboardUrl), max_workers: maxWorkers },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
}

export async function handleMachinesAndTokensRoute(
  req: Request,
  pathname: string,
  url: URL,
  deps: MachinesRouteDeps,
): Promise<Response | null> {
  if (pathname === "/api/machines" && req.method === "POST") {
    return handleRegisterMachine(req, deps);
  }
  if (pathname === "/api/machines" && req.method === "GET") {
    return jsonRes(deps.getMachines());
  }
  if (pathname.startsWith("/api/machines/") && !pathname.includes("/health-check") && req.method === "PATCH") {
    return handlePatchMachine(req, pathname, deps);
  }
  if (pathname.match(/^\/api\/machines\/[^/]+\/health-check$/) && req.method === "POST") {
    return handleHealthCheck(pathname, deps);
  }
  if (pathname.startsWith("/api/machines/") && req.method === "DELETE") {
    return handleDeleteMachine(pathname, deps);
  }
  if (pathname === "/api/join-token" && req.method === "POST") {
    return handleCreateJoinToken(req, url, deps);
  }
  if ((pathname === "/api/join-token" || pathname === "/api/join-tokens") && req.method === "GET") {
    try {
      const tokens = deps.sanitizeJoinTokenMetadata(deps.readJoinTokensFile());
      return jsonRes({ tokens }, 200, { "Cache-Control": "no-store" });
    } catch (err) {
      return jsonRes({ error: String(err) }, 500);
    }
  }
  return null;
}
