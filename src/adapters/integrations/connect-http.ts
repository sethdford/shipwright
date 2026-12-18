/** Secure curl HTTP transport and env/file helpers for `shipwright connect`. */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";

export function toStringEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function readOptionalFile(filePath: string): string | null {
  try {
    return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  } catch {
    return null;
  }
}

export function readFleetToken(env: Readonly<Record<string, string | undefined>>): {
  readonly ok: boolean;
  readonly token: string | null;
} {
  if (env.SHIPWRIGHT_FLEET_TOKEN?.trim()) {
    return { ok: true, token: env.SHIPWRIGHT_FLEET_TOKEN.trim() };
  }
  if (env.SHIPWRIGHT_FLEET_TOKEN_FILE) {
    try {
      const content = readFileSync(env.SHIPWRIGHT_FLEET_TOKEN_FILE, "utf8").trim();
      return content ? { ok: true, token: content } : { ok: false, token: null };
    } catch {
      return { ok: false, token: null };
    }
  }
  return { ok: true, token: null };
}

export async function curlVerifyInvite(
  runner: ProcessRunner,
  childEnv: Readonly<Record<string, string>>,
  dashboardUrl: string,
  inviteToken: string,
): Promise<string> {
  const res = await runner.run({
    argv: [
      "curl",
      "-s",
      "--max-time",
      "10",
      "-X",
      "POST",
      "-H",
      "Content-Type: application/json",
      "-d",
      "{}",
      "-H",
      "@-",
      `${dashboardUrl}/api/team/invite/verify`,
    ],
    env: childEnv,
    stdin: `X-Shipwright-Invite-Token: ${inviteToken}\n`,
    timeoutMs: 12_000,
  });
  return res.stdout;
}

function buildHeartbeatArgv(dashboardUrl: string, tmpBody: string, hasToken: boolean): string[] {
  const argv = [
    "curl",
    "-s",
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
    "--max-time",
    "5",
    "-X",
    "POST",
    "-H",
    "Content-Type: application/json",
    "--data-binary",
    `@${tmpBody}`,
  ];
  if (hasToken) argv.push("-H", "@-");
  argv.push(`${dashboardUrl}/api/connect/heartbeat`);
  return argv;
}

export async function curlSendHeartbeat(
  runner: ProcessRunner,
  env: Readonly<Record<string, string | undefined>>,
  childEnv: Readonly<Record<string, string>>,
  dashboardUrl: string,
  payloadJson: string,
): Promise<string> {
  const fleet = readFleetToken(env);
  if (!fleet.ok) return "000";
  const tmpBody = join(tmpdir(), `.sw-hb-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(tmpBody, payloadJson, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmpBody, 0o600);
    const res = await runner.run({
      argv: buildHeartbeatArgv(dashboardUrl, tmpBody, Boolean(fleet.token)),
      env: childEnv,
      stdin: fleet.token ? `X-Shipwright-Token: ${fleet.token}\n` : undefined,
      timeoutMs: 7000,
    });
    const code = res.stdout.trim();
    return /^\d{3}$/.test(code) ? code : "000";
  } finally {
    rmSync(tmpBody, { force: true });
  }
}

export async function curlSendDisconnect(
  runner: ProcessRunner,
  env: Readonly<Record<string, string | undefined>>,
  childEnv: Readonly<Record<string, string>>,
  dashboardUrl: string,
  payloadJson: string,
): Promise<void> {
  const fleet = readFleetToken(env);
  if (!fleet.ok) return;
  const argv = [
    "curl",
    "-s",
    "-o",
    "/dev/null",
    "--max-time",
    "5",
    "-X",
    "POST",
    "-H",
    "Content-Type: application/json",
    "-d",
    payloadJson,
  ];
  if (fleet.token) argv.push("-H", "@-");
  argv.push(`${dashboardUrl}/api/connect/disconnect`);
  await runner.run({
    argv,
    env: childEnv,
    stdin: fleet.token ? `X-Shipwright-Token: ${fleet.token}\n` : undefined,
    timeoutMs: 7000,
  });
}
