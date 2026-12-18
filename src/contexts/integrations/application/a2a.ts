/** Use case for `shipwright a2a` — outbound A2A v1.0 Agent Card discovery, task send & SSE streaming (F2). */
import type { Result } from "../../../shared/kernel/result";

export interface A2AClientIO {
  out(line: string): void;
  err(line: string): void;
}

export interface A2ACardView {
  readonly name: string;
  readonly url: string;
  readonly version: string;
  readonly skills?: readonly { readonly id: string; readonly name: string }[];
}

export interface A2ARequestParams {
  readonly origin: string;
  readonly skill: string;
  readonly text: string;
  readonly taskId?: string;
  readonly fenceToken?: string;
  readonly maxBudgetUsd?: number;
  readonly allowLoopback?: boolean;
}

export interface A2AStreamFrame {
  readonly event: string;
  readonly data: unknown;
}

export interface A2AClientPort {
  discover(origin: string, allowLoopback: boolean): Promise<Result<A2ACardView, string>>;
  send(params: A2ARequestParams): Promise<Result<Record<string, unknown>, string>>;
  stream(params: A2ARequestParams): Promise<Result<readonly A2AStreamFrame[], string>>;
}

const HELP_TEXT = [
  "shipwright a2a — Linux Foundation A2A v1.0 outbound client (discover, send, stream)",
  "",
  "USAGE",
  "  shipwright a2a discover <origin> [--allow-loopback] [--json]",
  "  shipwright a2a send <origin> --skill <id> --text <msg> [--task-id <id>] [--fence <tok>] [--budget <usd>] [--allow-loopback]",
  "  shipwright a2a stream <origin> --skill <id> --text <msg> [--task-id <id>] [--fence <tok>] [--budget <usd>] [--allow-loopback]",
].join("\n");

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

function buildTaskParams(origin: string, rest: readonly string[]): A2ARequestParams {
  const budgetRaw = flagValue(rest, "--budget");
  const budget = budgetRaw !== undefined ? Number(budgetRaw) : undefined;
  return {
    origin,
    skill: flagValue(rest, "--skill") ?? "deliver",
    text: flagValue(rest, "--text") ?? "",
    taskId: flagValue(rest, "--task-id"),
    fenceToken: flagValue(rest, "--fence"),
    maxBudgetUsd: budget !== undefined && Number.isFinite(budget) ? budget : undefined,
    allowLoopback: rest.includes("--allow-loopback"),
  };
}

async function handleDiscover(
  origin: string,
  allowLoopback: boolean,
  port: A2AClientPort,
  io: A2AClientIO,
): Promise<number> {
  const res = await port.discover(origin, allowLoopback);
  if (!res.ok) {
    io.err(`✗ ${res.error}`);
    return 1;
  }
  io.out(JSON.stringify(res.value, null, 2));
  return 0;
}

async function handleSendOrStream(
  mode: "send" | "stream",
  origin: string,
  rest: readonly string[],
  port: A2AClientPort,
  io: A2AClientIO,
): Promise<number> {
  const params = buildTaskParams(origin, rest);
  if (!params.text) {
    io.err("✗ --text <msg> is required");
    return 1;
  }
  if (mode === "send") {
    const res = await port.send(params);
    if (!res.ok) {
      io.err(`✗ ${res.error}`);
      return 1;
    }
    io.out(JSON.stringify(res.value, null, 2));
    return 0;
  }
  const res = await port.stream(params);
  if (!res.ok) {
    io.err(`✗ ${res.error}`);
    return 1;
  }
  io.out(JSON.stringify({ events: res.value }, null, 2));
  return 0;
}

export async function runA2A(
  args: readonly string[],
  port: A2AClientPort,
  io: A2AClientIO,
): Promise<number> {
  const [sub = "help", ...rest] = args;
  if (sub === "help" || sub === "--help" || sub === "-h" || rest.includes("--help")) {
    io.out(HELP_TEXT);
    return 0;
  }
  const origin = rest.find((a) => !a.startsWith("-")) ?? "";
  if (!origin) {
    io.err(`✗ Usage: shipwright a2a ${sub} <origin> [options]`);
    return 1;
  }
  if (sub === "discover") {
    return handleDiscover(origin, rest.includes("--allow-loopback"), port, io);
  }
  if (sub === "send" || sub === "stream") {
    return handleSendOrStream(sub, origin, rest, port, io);
  }
  io.err(`✗ Unknown subcommand: ${sub}`);
  return 1;
}
