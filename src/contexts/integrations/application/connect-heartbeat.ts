/** Heartbeat loop use case for `shipwright connect`. */
import type { ConnectPort } from "../connect-ports";
import {
  buildDisconnectPayloadJson,
  buildHeartbeatPayloadJson,
  nextBackoffSeconds,
  parseDaemonState,
  selectNewEvents,
} from "../domain/connect";

export async function runHeartbeatTick(
  port: ConnectPort,
  params: {
    dashboardUrl: string;
    developerId: string;
    machineName: string;
    fullHostname: string;
    platform: string;
    inviteToken: string | undefined;
    lastEventTs: string | null;
  },
): Promise<{ ok: boolean; httpCode: string; latestTs: string | null }> {
  const paths = port.paths();
  const dPid = port.readPidFile(paths.daemonPidFile);
  const daemonPid = dPid !== null && port.isProcessAlive(dPid) ? dPid : null;
  const { activeJobs, queued } = parseDaemonState(port.readDaemonStateRaw());
  const { events, latestTs } = selectNewEvents(port.readEventsRaw(), params.lastEventTs);
  const payload = buildHeartbeatPayloadJson({
    developerId: params.developerId,
    machineName: params.machineName,
    hostname: params.fullHostname,
    platform: params.platform,
    daemonPid,
    activeJobs,
    queued,
    events,
    ts: port.nowIso(),
    inviteToken: params.inviteToken,
  });
  const httpCode = await port.sendHeartbeat(params.dashboardUrl, payload);
  const ok = httpCode === "200" || httpCode === "201" || httpCode === "204";
  return { ok, httpCode, latestTs: ok ? latestTs : params.lastEventTs };
}

function logHeartbeatFailure(
  port: ConnectPort,
  httpCode: string,
  failures: number,
  backoff: number,
): void {
  if (httpCode === "401" || httpCode === "403") {
    port.appendConnectLog(
      `${port.nowIso()} ERROR: Dashboard rejected the fleet token (HTTP ${httpCode}) — set SHIPWRIGHT_FLEET_TOKEN to the dashboard's token`,
    );
  } else if (failures <= 3) {
    port.appendConnectLog(
      `${port.nowIso()} WARN: Dashboard unreachable (HTTP ${httpCode}), retrying in ${backoff}s`,
    );
  }
}

export async function runHeartbeatLoop(
  port: ConnectPort,
  dashboardUrl: string,
  developerId: string,
  machineName: string,
): Promise<number> {
  const [fullHostname, platform] = await Promise.all([
    port.resolveFullHostname(),
    port.resolvePlatform(),
  ]);
  const inviteToken = port.readTeamConfig()?.invite_token;
  let running = true;
  port.onShutdownSignal(async () => {
    running = false;
    await port.sendDisconnect(dashboardUrl, buildDisconnectPayloadJson(developerId, machineName));
    port.appendConnectLog("▸ Disconnected from dashboard");
  });
  let state = { lastEventTs: null as string | null, backoff: 5, failures: 0 };
  while (running) {
    const tick = await runHeartbeatTick(port, {
      dashboardUrl,
      developerId,
      machineName,
      fullHostname,
      platform,
      inviteToken,
      lastEventTs: state.lastEventTs,
    });
    if (tick.ok) {
      state = { lastEventTs: tick.latestTs, backoff: 5, failures: 0 };
      await port.sleep(10_000);
    } else {
      const failures = state.failures + 1;
      logHeartbeatFailure(port, tick.httpCode, failures, state.backoff);
      await port.sleep(state.backoff * 1000);
      state = { ...state, failures, backoff: nextBackoffSeconds(state.backoff, 30) };
    }
  }
  return 0;
}
