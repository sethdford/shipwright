/** Application use cases for `shipwright connect`. */
import type { ConnectIO, ConnectPort } from "../connect-ports";
import {
  isDashboardUrl,
  parseConnectArgs,
  parseInviteVerifyResponse,
  resolveDashboardUrl,
  resolveDeveloperId,
  resolveMachineName,
  serializeTeamConfig,
  validateInviteToken,
} from "../domain/connect";
import { renderConnectHelp } from "../domain/connect-help";
import { runHeartbeatLoop } from "./connect-heartbeat";

type EnvMap = Readonly<Record<string, string | undefined>>;

async function resolveIdentity(port: ConnectPort, env: EnvMap) {
  const [gitName, shortHost] = await Promise.all([
    port.resolveGitUserName(),
    port.resolveShortHostname(),
  ]);
  return {
    developerId: resolveDeveloperId(env.DEVELOPER_ID, gitName, env.USER),
    machineName: resolveMachineName(env.MACHINE_NAME, shortHost),
  };
}

function getDashboardUrl(port: ConnectPort, env: EnvMap, flagUrl: string | null): string {
  const cfg = port.readTeamConfig();
  return resolveDashboardUrl(
    flagUrl,
    env.DASHBOARD_URL,
    cfg?.dashboard_url,
    port.readDefaultDashboardPort(),
  );
}

async function cmdStart(
  port: ConnectPort,
  env: EnvMap,
  io: ConnectIO,
  urlFlag: string | null,
  warnings: readonly string[],
): Promise<number> {
  for (const w of warnings) io.out(`⚠ ${w}`);
  const dashboardUrl = getDashboardUrl(port, env, urlFlag);
  if (!isDashboardUrl(dashboardUrl)) {
    io.err(`✗ Not a dashboard address: ${dashboardUrl}`);
    io.out("  Use an http:// or https:// address, such as http://localhost:8767");
    return 1;
  }
  port.ensureShipwrightDir();
  const paths = port.paths();
  const existingPid = port.readPidFile(paths.pidFile);
  if (existingPid !== null) {
    if (port.isProcessAlive(existingPid)) {
      io.err(`✗ Connect already running (PID ${existingPid})`);
      io.out("  Stop it first: shipwright connect stop");
      return 1;
    }
    port.removePidFile();
  }
  const { developerId, machineName } = await resolveIdentity(port, env);
  io.out(`▸ Starting connect to ${dashboardUrl}`);
  io.out(`▸ Developer: ${developerId} @ ${machineName}`);
  const bgPid = await port.spawnHeartbeatWorker(dashboardUrl, developerId, machineName);
  port.writePidFile(bgPid);
  io.out(`✓ Connect started (PID ${bgPid})`);
  io.out(`  Logs: ${paths.connectLog}`);
  io.out("  Stop: shipwright connect stop");
  await port.recordEvent("connect.start", { dashboardUrl, developerId, machineName });
  return 0;
}

async function cmdStop(port: ConnectPort, io: ConnectIO): Promise<number> {
  const paths = port.paths();
  const pid = port.readPidFile(paths.pidFile);
  if (pid === null) {
    port.removePidFile();
    io.out("⚠ Connect is not running (no PID file)");
    return 0;
  }
  if (port.isProcessAlive(pid)) {
    await port.stopProcess(pid);
    io.out(`✓ Connect stopped (PID ${pid})`);
  } else {
    io.out(`⚠ Process ${pid} not running — cleaning up stale PID file`);
  }
  port.removePidFile();
  await port.recordEvent("connect.stop", { pid: String(pid) });
  return 0;
}

async function cmdStatus(
  port: ConnectPort,
  env: EnvMap,
  io: ConnectIO,
  version: string,
): Promise<number> {
  const paths = port.paths();
  const pid = port.readPidFile(paths.pidFile);
  const running = pid !== null && port.isProcessAlive(pid);
  const dashboardUrl = getDashboardUrl(port, env, null);
  const { developerId, machineName } = await resolveIdentity(port, env);

  io.out("");
  io.out(`  Shipwright Connect  v${version}`);
  io.out("  ══════════════════════════════════════════");
  io.out("");
  io.out(running ? `  Status:    connected (PID ${pid})` : "  Status:    disconnected");
  io.out(`  Dashboard: ${dashboardUrl}`);
  io.out(`  Developer: ${developerId}`);
  io.out(`  Machine:   ${machineName}`);
  if (running && pid !== null) {
    const started = await port.processStartTime(pid);
    if (started) io.out(`  Started:   ${started}`);
  }
  const cfg = port.readTeamConfig();
  if (cfg) io.out(`  Team:      ${cfg.team_name || "—"}`);
  io.out("");
  return 0;
}

async function readAndValidateToken(
  port: ConnectPort,
  tokenFile: string | null,
): Promise<string | null> {
  const raw = tokenFile ? port.readTokenFromFile(tokenFile) : await port.readTokenFromStdin();
  return raw ? validateInviteToken(raw) : null;
}

async function saveAndStartJoinedTeam(
  port: ConnectPort,
  env: EnvMap,
  io: ConnectIO,
  joinUrl: string,
  joinTeam: string,
  token: string,
): Promise<number> {
  const { developerId, machineName } = await resolveIdentity(port, env);
  port.saveTeamConfig(
    serializeTeamConfig({
      dashboard_url: joinUrl,
      team_name: joinTeam,
      developer_id: developerId,
      machine_name: machineName,
      invite_token: token,
      auto_connect: true,
    }),
  );
  io.out(`✓ Joined team ${joinTeam || "unknown"}`);
  io.out(`  Dashboard: ${joinUrl}`);
  io.out(`  Config: ${port.paths().teamConfigFile}`);
  io.out("▸ Starting connection...");
  await port.recordEvent("connect.join", { team: joinTeam || "unknown", dashboardUrl: joinUrl });
  return cmdStart(port, env, io, joinUrl, []);
}

async function cmdJoin(
  port: ConnectPort,
  env: EnvMap,
  io: ConnectIO,
  urlFlag: string | null,
  tokenFile: string | null,
  warnings: readonly string[],
): Promise<number> {
  for (const w of warnings) io.out(`⚠ ${w}`);
  const token = await readAndValidateToken(port, tokenFile);
  if (!token) {
    io.err("✗ No valid invite token (8-128 letters, digits or hyphens).");
    io.out("  Usage: shipwright connect join [--url <dashboard-url>] [--token-file <path>]");
    io.out("  Get a token from the dashboard: Settings → Team → Invite");
    return 1;
  }
  port.ensureShipwrightDir();
  const verifyUrl = urlFlag?.trim() || getDashboardUrl(port, env, null);
  io.out(`▸ Verifying invite token against ${verifyUrl}...`);
  const responseRaw = await port.verifyInvite(verifyUrl, token);
  if (!responseRaw.trim()) {
    io.err(`✗ Could not reach dashboard at ${verifyUrl}`);
    io.out("  Make sure the dashboard is running: shipwright dashboard start");
    return 1;
  }
  const parsed = parseInviteVerifyResponse(responseRaw);
  if (!parsed?.valid) {
    io.err(`✗ Invalid invite token: ${parsed?.error ?? "Unknown error"}`);
    return 1;
  }
  return saveAndStartJoinedTeam(
    port,
    env,
    io,
    parsed.dashboard_url || verifyUrl,
    parsed.team_name || "",
    token,
  );
}

export async function runConnect(
  args: readonly string[],
  port: ConnectPort,
  env: EnvMap,
  io: ConnectIO,
  version: string,
): Promise<number> {
  const parsed = parseConnectArgs(args);
  if (parsed.kind === "help") {
    io.out(renderConnectHelp(version));
    return 0;
  }
  if (parsed.kind === "unknown") {
    io.err(`✗ Unknown command: ${parsed.raw}`);
    io.out("");
    io.out(renderConnectHelp(version));
    return 1;
  }
  if (parsed.kind === "token-arg-error") {
    if (parsed.reason === "flag") {
      io.err("✗ Tokens are not accepted as arguments: argv and shell history expose them.");
      io.out("  Omit --token: the token is prompted for, or read from stdin or --token-file");
    } else {
      io.err("✗ Pass the invite token by prompt, stdin or --token-file, not as an argument.");
    }
    return 1;
  }
  if (parsed.kind === "start") return cmdStart(port, env, io, parsed.urlFlag, parsed.warnings);
  if (parsed.kind === "stop") return cmdStop(port, io);
  if (parsed.kind === "status") return cmdStatus(port, env, io, version);
  if (parsed.kind === "join") {
    return cmdJoin(port, env, io, parsed.urlFlag, parsed.tokenFile, parsed.warnings);
  }
  return runHeartbeatLoop(port, parsed.url, parsed.developerId, parsed.machineName);
}
