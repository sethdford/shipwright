import { describe, expect, test } from "bun:test";
import type { ProcessRequest, ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv } from "../../testing/test-env";
import { curlSendDisconnect, curlSendHeartbeat, curlVerifyInvite } from "./connect-http";

function recordingRunner(stdout = "200"): { runner: ProcessRunner; calls: ProcessRequest[] } {
  const calls: ProcessRequest[] = [];
  return {
    calls,
    runner: {
      async run(req) {
        calls.push(req);
        return { exitCode: 0, stdout, stderr: "", timedOut: false };
      },
    },
  };
}

describe("connect-http transport", () => {
  test("passes invite and fleet tokens on stdin only, never in argv", async () => {
    const { runner, calls } = recordingRunner("200");
    const env = { SHIPWRIGHT_FLEET_TOKEN: "fleet-s3cret" };

    await curlVerifyInvite(runner, env, "http://dash.test", "invite-s3cret");
    expect(calls[0]?.argv.join(" ")).not.toContain("invite-s3cret");
    expect(calls[0]?.stdin).toBe("X-Shipwright-Invite-Token: invite-s3cret\n");

    const code = await curlSendHeartbeat(
      runner,
      env,
      env,
      "http://dash.test",
      '{"invite_token":"inv-body"}',
    );
    expect(code).toBe("200");
    expect(calls[1]?.argv.join(" ")).not.toContain("fleet-s3cret");
    expect(calls[1]?.argv.join(" ")).not.toContain("inv-body");
    expect(calls[1]?.stdin).toBe("X-Shipwright-Token: fleet-s3cret\n");

    await curlSendDisconnect(runner, env, env, "http://dash.test", '{"developer_id":"d"}');
    expect(calls[2]?.argv.at(-1)).toBe("http://dash.test/api/connect/disconnect");
    expect(calls[2]?.argv.join(" ")).not.toContain("fleet-s3cret");
    expect(calls[2]?.stdin).toBe("X-Shipwright-Token: fleet-s3cret\n");
  });

  test("fails closed when SHIPWRIGHT_FLEET_TOKEN_FILE is unreadable", async () => {
    const t = createTestEnv();
    try {
      const { runner, calls } = recordingRunner("200");
      const env = { SHIPWRIGHT_FLEET_TOKEN_FILE: `${t.root}/missing-token-file` };
      expect(await curlSendHeartbeat(runner, env, env, "http://dash.test", "{}")).toBe("000");
      await curlSendDisconnect(runner, env, env, "http://dash.test", "{}");
      expect(calls).toHaveLength(0);
    } finally {
      t.cleanup();
    }
  });
});
