/**
 * Port of `scripts/sw-tracker.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  extractExternalIssueRef,
  getStageDescription,
  isTrackerAvailable,
  parseTrackerConfig,
} from "../domain/tracker";

export interface TrackerIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright tracker — External issue tracker router (Linear, Jira, GitHub)",
  "",
  "USAGE",
  "  shipwright tracker <available|status|notify|describe|init|help>",
].join("\n");

async function loadTrackerConfig(ws: WorkspaceStore) {
  const raw = await ws.readText(`${ws.home}/.shipwright/tracker-config.json`);
  const legacy = await ws.readText(`${ws.home}/.shipwright/linear-config.json`);
  return parseTrackerConfig(raw, legacy);
}

async function handleNotify(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TrackerIO,
): Promise<number> {
  const cfg = await loadTrackerConfig(ws);
  if (!isTrackerAvailable(cfg)) {
    io.out("No tracker provider is set, so nothing was recorded.");
    return 0;
  }
  const [, event = "", issue = ""] = args;
  const stage = args[3] ?? "";
  let externalRef: { linearId?: string; jiraKey?: string } = {};
  if (ws.env.NO_GITHUB !== "true" && ws.env.NO_GITHUB !== "1") {
    const view = await ws.run(["gh", "issue", "view", issue, "--json", "body"]);
    if (view.exitCode === 0) externalRef = extractExternalIssueRef(view.stdout);
  }
  const ev = {
    type: "tracker.notify",
    provider: cfg.provider,
    event,
    issue,
    ...(stage ? { stage, description: getStageDescription(stage) } : {}),
    ...externalRef,
    ts: new Date().toISOString(),
  };
  const evPath = `${ws.home}/.shipwright/events.jsonl`;
  const prev = (await ws.readText(evPath)) ?? "";
  await ws.writeText(evPath, `${prev}${JSON.stringify(ev)}\n`);
  io.out(`Recorded ${event} #${issue} for ${cfg.provider} in ${evPath} (not sent)`);
  return 0;
}

async function handleInit(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TrackerIO,
): Promise<number> {
  const provider = args[1] ?? "";
  if (!["none", "github", "linear", "jira"].includes(provider)) {
    io.err("Usage: shipwright tracker init <none|github|linear|jira>");
    return 1;
  }
  await ws.writeText(
    `${ws.home}/.shipwright/tracker-config.json`,
    `${JSON.stringify({ provider }, null, 2)}\n`,
  );
  io.out(`Initialized tracker config (provider: ${provider})`);
  return 0;
}

export async function runTracker(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TrackerIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "available") {
    const cfg = await loadTrackerConfig(ws);
    io.out(isTrackerAvailable(cfg) ? "true" : "false");
    return 0;
  }
  if (sub === "status") {
    const cfg = await loadTrackerConfig(ws);
    io.out(`Provider: ${cfg.provider} (available: ${isTrackerAvailable(cfg)})`);
    return 0;
  }
  if (sub === "describe") {
    io.out(getStageDescription(args[1] ?? ""));
    return 0;
  }
  if (sub === "notify") return handleNotify(args, ws, io);
  if (sub === "init") return handleInit(args, ws, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
