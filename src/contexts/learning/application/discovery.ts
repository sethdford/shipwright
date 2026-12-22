/**
 * Port of `scripts/sw-discovery.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type ConsumptionRecord,
  computeDiscoveryConfidence,
  type DiscoveryEntry,
  patternsOverlap,
  prioritizeDiscovery,
} from "../domain/discovery";

export interface DiscoveryIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright discovery — Cross-pipeline discovery broadcast, query & memory promotion",
  "",
  "USAGE",
  "  shipwright discovery <command> [args]",
  "",
  "COMMANDS",
  "  broadcast <cat> <pattern> <summary> [details]  Broadcast a discovery",
  "  query <pattern>                                Query matching discoveries",
  "  inject <pattern>                               Emit prompt-ready discovery context",
  "  status                                         Show discovery store status",
  "  clean [hours]                                  Delete discoveries older than this (default 24)",
  "  prioritize <category> [severity]               Compute priority tier (P0-P3)",
  "  score <evidence> <freshness> <corroboration>   Compute confidence score (0-100)",
  "  acknowledge <id> [helpful|unhelpful]           Record that a discovery was used",
  "  overlap <patA> <patB>                          Check if two patterns overlap",
  "  stats <id>                                     Show consumption stats for a discovery",
  "  help                                           Show this help message",
].join("\n");

function discFile(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/discoveries.jsonl`;
}

async function readDiscoveries(ws: WorkspaceStore): Promise<DiscoveryEntry[]> {
  const raw = await ws.readText(discFile(ws));
  if (!raw) return [];
  const entries: DiscoveryEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as DiscoveryEntry);
    } catch {
      /* ignore corrupt line */
    }
  }
  return entries;
}

async function handleBroadcast(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DiscoveryIO,
): Promise<number> {
  const category = args[1] ?? "";
  const pattern = args[2] ?? "";
  const summary = args[3] ?? "";
  const details = args[4] ?? "";
  if (!category || !pattern || !summary) {
    io.err("Usage: shipwright discovery broadcast <category> <pattern> <summary> [details]");
    return 1;
  }
  const now = Date.now();
  const epoch = Math.floor(now / 1000);
  const entry: DiscoveryEntry = {
    id: `${epoch}-${crypto.randomUUID().slice(0, 8)}`,
    ts: new Date(now).toISOString(),
    ts_epoch: epoch,
    category,
    file_pattern: pattern,
    summary,
    details,
    priority: prioritizeDiscovery(category),
  };
  const prev = (await ws.readText(discFile(ws))) ?? "";
  await ws.writeText(discFile(ws), `${prev}${JSON.stringify(entry)}\n`);
  io.out(`Broadcast discovery [${entry.priority}] ${category} (${pattern}): ${summary}`);
  io.out(`id: ${entry.id}`);
  return 0;
}

async function handleQueryOrInject(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: DiscoveryIO,
): Promise<number> {
  const pattern = args[1] ?? "";
  if (!pattern) {
    io.err(`Usage: shipwright discovery ${sub} <pattern>`);
    return 1;
  }
  const matches = (await readDiscoveries(ws)).filter((d) =>
    patternsOverlap(d.file_pattern, pattern),
  );
  if (matches.length === 0) {
    io.out("No relevant discoveries found.");
    return 0;
  }
  const lines = matches.map((m) => {
    const line = `[${m.priority}] ${m.category} (${m.file_pattern}): ${m.summary}`;
    return sub === "query" ? `${line}  id: ${m.id}` : line;
  });
  const bullets = lines.map((l) => `- ${l}`).join("\n");
  io.out(sub === "inject" ? `## Relevant Discoveries\n${bullets}` : lines.join("\n"));
  return 0;
}

const VERDICTS: Readonly<Record<string, boolean>> = {
  helpful: true,
  unhelpful: false,
  true: true,
  false: false,
};

function withUse(
  id: string,
  raw: string | null,
  pipeline: string,
  helpful: boolean,
): ConsumptionRecord {
  const prev: ConsumptionRecord = raw
    ? (JSON.parse(raw) as ConsumptionRecord)
    : { discovery_id: id, consumed_by: [], consumption_count: 0, helpful_count: 0 };
  const use = { pipeline_id: pipeline, ts: new Date().toISOString(), helpful };
  return {
    discovery_id: id,
    consumed_by: [...prev.consumed_by, use],
    consumption_count: prev.consumption_count + 1,
    helpful_count: prev.helpful_count + (helpful ? 1 : 0),
  };
}

async function handleAckAndStats(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: DiscoveryIO,
): Promise<number> {
  const id = args[1] ?? "";
  if (!id) {
    io.err(`Usage: shipwright discovery ${sub} <id>`);
    return 1;
  }
  if (!(await readDiscoveries(ws)).some((d) => d.id === id)) {
    io.err(`No discovery: ${id}`);
    return 1;
  }
  const path = `${ws.home}/.shipwright/discoveries/consumption-${id}.json`;
  const raw = await ws.readText(path);
  if (sub === "stats") {
    io.out(
      raw?.trim()
        ? raw.trim()
        : JSON.stringify({ discovery_id: id, consumption_count: 0, helpful_count: 0 }),
    );
    return 0;
  }
  const verdict = args[2] ?? "helpful";
  if (!Object.hasOwn(VERDICTS, verdict)) {
    io.err(`Say one of: ${Object.keys(VERDICTS).join(", ")}`);
    return 1;
  }
  const helpful = VERDICTS[verdict] === true;
  const updated = withUse(id, raw, ws.env.PIPELINE_ID ?? "local", helpful);
  await ws.writeText(path, `${JSON.stringify(updated, null, 2)}\n`);
  io.out(`Acknowledged discovery ${id} (count: ${updated.consumption_count})`);
  return 0;
}

function handlePureSub(sub: string, args: readonly string[], io: DiscoveryIO): number | null {
  if (sub === "prioritize") {
    io.out(prioritizeDiscovery(args[1] ?? "", args[2] ?? "medium"));
    return 0;
  }
  if (sub === "score") {
    const [evidence = NaN, freshness = NaN, corroboration = NaN] = args.slice(1).map(Number);
    if (![evidence, freshness, corroboration].every(Number.isFinite)) {
      io.err("Usage: shipwright discovery score <evidence> <freshness> <corroboration>");
      return 1;
    }
    io.out(String(computeDiscoveryConfidence(evidence, freshness, corroboration)));
    return 0;
  }
  if (sub === "overlap") {
    const ok = patternsOverlap(args[1] ?? "", args[2] ?? "");
    io.out(ok ? "true" : "false");
    return ok ? 0 : 1;
  }
  return null;
}

export async function runDiscovery(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DiscoveryIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const pure = handlePureSub(sub, args, io);
  if (pure !== null) return pure;
  if (sub === "broadcast") return handleBroadcast(args, ws, io);
  if (sub === "query" || sub === "inject") return handleQueryOrInject(sub, args, ws, io);
  if (sub === "acknowledge" || sub === "stats") return handleAckAndStats(sub, args, ws, io);
  if (sub === "status") {
    const entries = await readDiscoveries(ws);
    io.out(`Total discoveries: ${entries.length}`);
    return 0;
  }
  if (sub === "clean") {
    const hours = Number(args[1] ?? 24);
    if (!Number.isFinite(hours) || hours <= 0) {
      io.err("Usage: shipwright discovery clean [hours]");
      return 1;
    }
    const entries = await readDiscoveries(ws);
    const oldest = Math.floor(Date.now() / 1000) - hours * 3600;
    const active = entries.filter((d) => d.ts_epoch >= oldest);
    if (active.length < entries.length) {
      await ws.writeText(discFile(ws), active.map((d) => `${JSON.stringify(d)}\n`).join(""));
    }
    io.out(
      `Cleaned ${entries.length - active.length} expired discoveries (${active.length} active).`,
    );
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
