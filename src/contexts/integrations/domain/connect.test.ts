import { describe, expect, test } from "bun:test";
import {
  buildDisconnectPayloadJson,
  buildHeartbeatPayloadJson,
  isDashboardUrl,
  nextBackoffSeconds,
  parseConnectArgs,
  parseInviteVerifyResponse,
  resolveDashboardUrl,
  resolveDeveloperId,
  resolveMachineName,
  selectNewEvents,
  serializeTeamConfig,
  validateInviteToken,
} from "./connect";

describe("connect domain", () => {
  test("parses commands and rejects token arguments", () => {
    expect(parseConnectArgs([])).toEqual({ kind: "help" });
    expect(parseConnectArgs(["start", "--url", "http://dash:8767"])).toEqual({
      kind: "start",
      urlFlag: "http://dash:8767",
      warnings: [],
    });
    expect(parseConnectArgs(["join", "--token", "secret-token"])).toEqual({
      kind: "token-arg-error",
      reason: "flag",
    });
    expect(parseConnectArgs(["join", "secret-token"])).toEqual({
      kind: "token-arg-error",
      reason: "positional",
    });
    expect(parseConnectArgs(["join", "--url=http://d", "--token-file=/tmp/t"])).toEqual({
      kind: "join",
      urlFlag: "http://d",
      tokenFile: "/tmp/t",
      warnings: [],
    });
    expect(parseConnectArgs(["unknown"])).toEqual({ kind: "unknown", raw: "unknown" });
  });

  test("validates invite tokens and resolves identity/URL precedence", () => {
    expect(validateInviteToken("  valid-token-123 \n")).toBe("valid-token-123");
    expect(validateInviteToken("short")).toBeNull();
    expect(validateInviteToken("bad!token$chars")).toBeNull();

    expect(resolveDashboardUrl("http://flag", "http://env", "http://cfg", 8767)).toBe(
      "http://flag",
    );
    expect(resolveDashboardUrl(null, "http://env", "http://cfg", 8767)).toBe("http://env");
    expect(resolveDashboardUrl(null, undefined, "http://cfg", 8767)).toBe("http://cfg");
    expect(resolveDashboardUrl(null, undefined, undefined, 9000)).toBe("http://localhost:9000");

    expect(resolveDeveloperId("env-dev", "git-dev", "user-dev")).toBe("env-dev");
    expect(resolveDeveloperId(undefined, "git-dev", "user-dev")).toBe("git-dev");
    expect(resolveDeveloperId(undefined, null, "user-dev")).toBe("user-dev");
    expect(resolveMachineName("my-box", "host-a")).toBe("my-box");
    expect(resolveMachineName(undefined, "host-a")).toBe("host-a");
  });

  test("builds heartbeat/disconnect payloads, parses daemon state, and filters event deltas", () => {
    const hb = JSON.parse(
      buildHeartbeatPayloadJson({
        developerId: "dev",
        machineName: "mac",
        hostname: "mac.local",
        platform: "darwin",
        daemonPid: 42,
        activeJobs: [{ issue: 1, title: "Fix", stage: "build" }],
        queued: [2],
        events: [{ ts: "2026-01-01T00:00:00Z", type: "done" }],
        ts: "2026-01-01T00:00:01Z",
        inviteToken: "inv-12345678",
      }),
    );
    expect(hb.daemon_running).toBe(true);
    expect(hb.invite_token).toBe("inv-12345678");
    expect(JSON.parse(buildDisconnectPayloadJson("dev", "mac"))).toEqual({
      developer_id: "dev",
      machine_name: "mac",
    });

    const history = [{ ts: "2026-01-01T00:00:01Z" }, { ts: "2026-01-01T00:00:02Z" }];
    expect(selectNewEvents(history, "2026-01-01T00:00:01Z")).toEqual({
      events: [{ ts: "2026-01-01T00:00:02Z" }],
      latestTs: "2026-01-01T00:00:02Z",
    });
    expect(selectNewEvents([], "before")).toEqual({ events: [], latestTs: "before" });
    expect(nextBackoffSeconds(5)).toBe(10);
    expect(nextBackoffSeconds(20)).toBe(30);

    expect(parseInviteVerifyResponse('{"valid":true,"team_name":"alpha"}')?.valid).toBe(true);
    expect(
      serializeTeamConfig({
        dashboard_url: "http://x",
        team_name: "t",
        developer_id: "d",
        machine_name: "m",
      }),
    ).toContain('"dashboard_url"');
  });

  test.each([
    ["http://localhost:8767", true],
    ["HTTPS://dash.example.com/base", true],
    ["notaurl", false],
    ["localhost:8767", false],
    ["ftp://host", false],
    ["http:host", false],
    ["http://", false],
    ["http://a b", false],
  ])("isDashboardUrl(%s) is %p", (url, expected) => {
    expect(isDashboardUrl(url)).toBe(expected);
  });
});
