/** Use case for `shipwright a2a` — outbound A2A v1.0 Agent Card discovery, task send & SSE streaming (F2). */
import type { Result } from "../../../shared/kernel/result";
import { PIPELINE_SKILL } from "../domain/a2a-task";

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

export interface A2ATaskRef {
  readonly origin: string;
  readonly taskId: string;
  readonly allowLoopback?: boolean;
}

export interface A2AStreamFrame {
  readonly event: string;
  readonly data: unknown;
}

export interface A2AClientPort {
  discover(origin: string, allowLoopback: boolean): Promise<Result<A2ACardView, string>>;
  send(params: A2ARequestParams): Promise<Result<Record<string, unknown>, string>>;
  ask(
    method: "tasks/get" | "tasks/cancel",
    task: A2ATaskRef,
  ): Promise<Result<Record<string, unknown>, string>>;
  /** Tells every frame to `onFrame` as it comes in. */
  stream(
    params: A2ARequestParams,
    onFrame: (frame: A2AStreamFrame) => void,
  ): Promise<Result<readonly A2AStreamFrame[], string>>;
}

const HELP_TEXT = [
  "shipwright a2a — hand a task to another agent over A2A v1.0, or take one on",
  "",
  "USAGE",
  "  shipwright a2a discover <origin> [--allow-loopback] [--json]",
  "  shipwright a2a send <origin> --skill <id> --text <msg> [--task-id <id>] [--fence <tok>] [--budget <usd>] [--allow-loopback]",
  "  shipwright a2a stream <origin> --skill <id> --text <msg> [--task-id <id>] [--fence <tok>] [--budget <usd>] [--allow-loopback]",
  "  shipwright a2a get <origin> --task-id <id> [--allow-loopback]",
  "  shipwright a2a cancel <origin> --task-id <id> [--allow-loopback]",
  "  shipwright a2a task <accept|show|cancel> --id <id> [--text <msg>] [--budget <usd>]",
  "",
  `The skill is ${PIPELINE_SKILL} unless --skill names another.`,
  "SHIPWRIGHT_A2A_TOKEN is sent as a bearer token to an agent that asks who calls.",
  "`task` is how this factory's dashboard answers POST /a2a: a task becomes a labelled issue.",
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
    skill: flagValue(rest, "--skill") ?? PIPELINE_SKILL,
    text: flagValue(rest, "--text") ?? "",
    taskId: flagValue(rest, "--task-id"),
    fenceToken: flagValue(rest, "--fence"),
    maxBudgetUsd: budget !== undefined && Number.isFinite(budget) ? budget : undefined,
    allowLoopback: rest.includes("--allow-loopback"),
  };
}

/** Prints the answer of the other agent, or why there is none. */
function report(answer: Result<unknown, string>, io: A2AClientIO): number {
  if (!answer.ok) {
    io.err(`✗ ${answer.error}`);
    return 1;
  }
  io.out(JSON.stringify(answer.value, null, 2));
  return 0;
}

/** One line for a change of state, so that a person can follow a task that takes long. */
function tellFrame({ data }: A2AStreamFrame, io: A2AClientIO): void {
  const { result } = (data ?? {}) as { result?: { state?: unknown; message?: unknown } };
  if (typeof result?.state !== "string") return;
  io.err([result.state, result.message].filter((t) => typeof t === "string").join(": "));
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
  if (mode === "send") return report(await port.send(params), io);
  const res = await port.stream(params, (frame) => tellFrame(frame, io));
  return report(res.ok ? { ok: true, value: { events: res.value } } : res, io);
}

async function handleAsk(
  method: "tasks/get" | "tasks/cancel",
  origin: string,
  rest: readonly string[],
  port: A2AClientPort,
  io: A2AClientIO,
): Promise<number> {
  const taskId = flagValue(rest, "--task-id");
  if (!taskId) {
    io.err("✗ --task-id <id> is required");
    return 1;
  }
  const allowLoopback = rest.includes("--allow-loopback");
  return report(await port.ask(method, { origin, taskId, allowLoopback }), io);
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
  if (sub === "discover")
    return report(await port.discover(origin, rest.includes("--allow-loopback")), io);
  if (sub === "send" || sub === "stream") return handleSendOrStream(sub, origin, rest, port, io);
  if (sub === "get" || sub === "cancel") return handleAsk(`tasks/${sub}`, origin, rest, port, io);
  io.err(`✗ Unknown subcommand: ${sub}`);
  return 1;
}
