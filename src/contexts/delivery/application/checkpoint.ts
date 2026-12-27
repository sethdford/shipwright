/**
 * Port of `scripts/sw-checkpoint.sh` (F2 — uses WorkspaceStore port only).
 * Supports save, restore, list, clear, expire, save-context, restore-context, help.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { readTestsPassing } from "../domain/tests-passing-arg";

export interface CheckpointIO {
  out(line: string): void;
  err(line: string): void;
}

const CHECKPOINT_DIR = ".claude/pipeline-artifacts/checkpoints";

const HELP_TEXT = [
  "Shipwright Checkpoint",
  "",
  "USAGE",
  "  shipwright checkpoint <command> [options]",
  "",
  "COMMANDS",
  "  save             Save stage checkpoint JSON (--stage, --iteration, --git-sha, --files-modified, --tests-passing [true|false], --loop-state)",
  "  restore          Print saved checkpoint JSON (--stage)",
  "  list             List all saved checkpoints",
  "  clear            Remove checkpoint (--stage <name> | --all)",
  "  expire           Remove checkpoints older than N hours (--hours <n>)",
  "  save-context     Capture Claude resume context from SW_LOOP_* env vars (--stage)",
  "  restore-context  Emit shell exports for RESTORED_* and SW_LOOP_* (--stage)",
].join("\n");

function parseFlag(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === name && args[i + 1] !== undefined) return args[i + 1];
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
  }
  return undefined;
}

function cpPath(ws: WorkspaceStore, stage: string): string {
  return `${ws.cwd}/${CHECKPOINT_DIR}/${stage}-checkpoint.json`;
}

function ctxPath(ws: WorkspaceStore, stage: string): string {
  return `${ws.cwd}/${CHECKPOINT_DIR}/${stage}-claude-context.json`;
}

async function resolveGitSha(ws: WorkspaceStore, explicit?: string): Promise<string> {
  if (explicit) return explicit;
  const r = await ws.run(["git", "rev-parse", "HEAD"], { cwd: ws.cwd, timeoutMs: 3_000 });
  return r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : "unknown";
}

async function handleSave(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
  nowIso: string,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.out(HELP_TEXT);
    return 0;
  }
  const stage = parseFlag(args, "--stage");
  if (!stage) {
    io.err("Missing required --stage");
    return 1;
  }
  const tests = readTestsPassing(args);
  if (!tests.ok) {
    io.err(`Invalid --tests-passing value: "${tests.value}" (use true or false)`);
    return 1;
  }
  const iter = Number(parseFlag(args, "--iteration") ?? "0") || 0;
  const gitSha = await resolveGitSha(ws, parseFlag(args, "--git-sha"));
  const filesModified = (parseFlag(args, "--files-modified") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const payload = {
    stage,
    iteration: iter,
    files_modified: filesModified,
    tests_passing: tests.passing,
    git_sha: gitSha,
    loop_state: parseFlag(args, "--loop-state") ?? "",
    created_at: nowIso,
  };
  await ws.writeText(cpPath(ws, stage), `${JSON.stringify(payload, null, 2)}\n`);
  io.out(`✓ Checkpoint saved for stage ${stage} (iteration ${iter})`);
  return 0;
}

async function handleRestore(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
): Promise<number> {
  const stage = parseFlag(args, "--stage");
  if (!stage) {
    io.err("Missing required --stage");
    return 1;
  }
  const raw = await ws.readText(cpPath(ws, stage));
  if (!raw) return 1;
  try {
    JSON.parse(raw);
  } catch {
    io.err(`Corrupt checkpoint for stage: ${stage}`);
    return 1;
  }
  io.out(raw.trimEnd());
  return 0;
}

async function handleList(ws: WorkspaceStore, io: CheckpointIO): Promise<number> {
  const dir = `${ws.cwd}/${CHECKPOINT_DIR}`;
  const files = (await ws.listDir(dir))
    .filter((f) => f.endsWith("-checkpoint.json"))
    .sort(byCodeUnit);
  io.out("  Checkpoints\n");
  if (files.length === 0) {
    io.out("  No checkpoints found.");
    return 0;
  }
  let count = 0;
  for (const f of files) {
    const raw = await ws.readText(`${dir}/${f}`);
    if (!raw) continue;
    try {
      const cp = JSON.parse(raw) as Record<string, unknown>;
      count++;
      const sha = String(cp.git_sha ?? "").slice(0, 7);
      const tests = cp.tests_passing ? "✓" : "✗";
      io.out(
        `  ● ${String(cp.stage)}  iter:${String(cp.iteration ?? 0)}  tests:${tests}  sha:${sha}`,
      );
      io.out(`    ${String(cp.created_at ?? "")}`);
    } catch {
      /* skip corrupt */
    }
  }
  io.out(`\n  ${count} checkpoint(s)`);
  return 0;
}

async function handleClear(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
): Promise<number> {
  const dir = `${ws.cwd}/${CHECKPOINT_DIR}`;
  if (args.includes("--all")) {
    const files = (await ws.listDir(dir)).filter((f) => f.endsWith("-checkpoint.json"));
    for (const f of files) {
      const stage = f.replace(/-checkpoint\.json$/, "");
      await ws.remove(`${dir}/${f}`);
      if (await ws.exists(ctxPath(ws, stage))) await ws.remove(ctxPath(ws, stage));
    }
    io.out(`✓ Cleared ${files.length} checkpoint(s)`);
    return 0;
  }
  const stage = parseFlag(args, "--stage");
  if (!stage) {
    io.err("Missing --stage or --all");
    return 1;
  }
  const target = cpPath(ws, stage);
  if (await ws.exists(target)) {
    await ws.remove(target);
    if (await ws.exists(ctxPath(ws, stage))) await ws.remove(ctxPath(ws, stage));
    io.out(`✓ Cleared checkpoint for stage ${stage}`);
  } else {
    io.out(`⚠ No checkpoint found for stage ${stage}`);
  }
  return 0;
}

async function handleExpire(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
  nowMs: number,
): Promise<number> {
  const hours = Number(parseFlag(args, "--hours") ?? "24") || 24;
  const maxAgeMs = hours * 3600 * 1000;
  const dir = `${ws.cwd}/${CHECKPOINT_DIR}`;
  const files = (await ws.listDir(dir)).filter((f) => f.endsWith("-checkpoint.json"));
  let expired = 0;
  for (const f of files) {
    const raw = await ws.readText(`${dir}/${f}`);
    if (!raw) continue;
    try {
      const cp = JSON.parse(raw) as { created_at?: string };
      const ts = cp.created_at ? Date.parse(cp.created_at) : Number.NaN;
      if (Number.isFinite(ts) && nowMs - ts > maxAgeMs) {
        await ws.remove(`${dir}/${f}`);
        expired++;
      }
    } catch {
      /* ignore */
    }
  }
  io.out(`✓ Expired ${expired} checkpoint(s) older than ${hours}h`);
  return 0;
}

async function handleSaveContext(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
): Promise<number> {
  const stage = parseFlag(args, "--stage") ?? "build";
  const goal =
    ws.env.SW_LOOP_GOAL ||
    (ws.env.SW_LOOP_GOAL_FILE ? ((await ws.readText(ws.env.SW_LOOP_GOAL_FILE)) ?? "") : "");
  const findings =
    ws.env.SW_LOOP_FINDINGS ||
    (ws.env.SW_LOOP_FINDINGS_FILE ? ((await ws.readText(ws.env.SW_LOOP_FINDINGS_FILE)) ?? "") : "");
  const testOutput =
    ws.env.SW_LOOP_TEST_OUTPUT ||
    (ws.env.SW_LOOP_TEST_OUTPUT_FILE
      ? ((await ws.readText(ws.env.SW_LOOP_TEST_OUTPUT_FILE)) ?? "")
      : "");
  const diff = await ws.run(["git", "diff", "--name-only", "HEAD"], {
    cwd: ws.cwd,
    timeoutMs: 3_000,
  });
  const modified =
    diff.exitCode === 0 && diff.stdout.trim()
      ? diff.stdout.trim()
      : (ws.env.SW_LOOP_MODIFIED ?? "");
  const payload = {
    ...(goal ? { goal } : {}),
    ...(findings ? { findings } : {}),
    modified_files: modified,
    ...(testOutput ? { last_test_output: testOutput } : {}),
    iteration: Number(ws.env.SW_LOOP_ITERATION ?? "0") || 0,
    status: ws.env.SW_LOOP_STATUS || "running",
  };
  await ws.writeText(ctxPath(ws, stage), `${JSON.stringify(payload, null, 2)}\n`);
  io.out(`✓ Saved context for stage ${stage}`);
  return 0;
}

async function handleRestoreContext(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
): Promise<number> {
  const stage = parseFlag(args, "--stage") ?? args[0] ?? "build";
  const raw = await ws.readText(ctxPath(ws, stage));
  if (!raw) return 1;
  const ctx = JSON.parse(raw) as Record<string, unknown>;
  const q = (v: unknown) => JSON.stringify(String(v ?? ""));
  io.out(
    [
      `export RESTORED_GOAL=${q(ctx.goal)}`,
      `export RESTORED_FINDINGS=${q(ctx.findings)}`,
      `export RESTORED_MODIFIED=${q(ctx.modified_files)}`,
      `export RESTORED_TEST_OUTPUT=${q(ctx.last_test_output)}`,
      `export RESTORED_ITERATION=${q(ctx.iteration ?? 0)}`,
      `export RESTORED_STATUS=${q(ctx.status)}`,
      `export SW_LOOP_GOAL=${q(ctx.goal)}`,
      `export SW_LOOP_FINDINGS=${q(ctx.findings)}`,
      `export SW_LOOP_MODIFIED=${q(ctx.modified_files)}`,
      `export SW_LOOP_TEST_OUTPUT=${q(ctx.last_test_output)}`,
      `export SW_LOOP_ITERATION=${q(ctx.iteration ?? 0)}`,
      `export SW_LOOP_STATUS=${q(ctx.status)}`,
    ].join("\n"),
  );
  return 0;
}

export async function runCheckpoint(
  args: readonly string[],
  ws: WorkspaceStore,
  io: CheckpointIO,
  nowMs = Date.now(),
): Promise<number> {
  const cmd = args[0] ?? "help";
  const rest = args.slice(1);
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "save") return handleSave(rest, ws, io, new Date(nowMs).toISOString());
  if (cmd === "restore") return handleRestore(rest, ws, io);
  if (cmd === "list") return handleList(ws, io);
  if (cmd === "clear") return handleClear(rest, ws, io);
  if (cmd === "expire") return handleExpire(rest, ws, io, nowMs);
  if (cmd === "save-context") return handleSaveContext(rest, ws, io);
  if (cmd === "restore-context") return handleRestoreContext(rest, ws, io);
  io.err(`Unknown command: ${cmd}\n\n${HELP_TEXT}`);
  return 1;
}
