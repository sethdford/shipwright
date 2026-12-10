import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commands } from "../../src/cli/commands";
import { loadProgress, type ProgressEntry, ROOT, ROUTER_FILE } from "./progress";

// A command name, optionally quoted: hello, "hello" or 'hello'.
const NAME = String.raw`(["']?)([a-z0-9-]+)\1(?=[\s;)]|$)`;
// `run_ts <name>` helper calls and inline `bun $SCRIPT_DIR/../src/cli.ts <name>` (any quoting of
// $SCRIPT_DIR / ${SCRIPT_DIR}).
const TS_ROUTE = new RegExp(
  String.raw`(?:\brun_ts\s+|\bbun\s+"?\$(?:SCRIPT_DIR|\{SCRIPT_DIR\})/\.\./src/cli\.ts"?\s+)${NAME}`,
  "g",
);
// Anything that looks like a TypeScript route; a line like this must parse, or the gate fails closed.
const ROUTE_HINT = /src\/cli\.ts|\brun_ts\s/;
const RUN_TS_DEFINITION = /^\s*(?:function\s+)?run_ts\s*\(\s*\)/;
const READY = new Set<ProgressEntry["status"]>(["parity-green", "bash-deleted", "ts-native"]);

const braceDelta = (line: string) =>
  (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);

/** Command names routed to TypeScript, plus a problem for each route line that cannot be parsed. */
function scanRoutes(router: string): { names: string[]; unparsed: string[] } {
  const names: string[] = [];
  const unparsed: string[] = [];
  let definitionDepth = 0;
  router.split("\n").forEach((line, index) => {
    if (definitionDepth > 0 || RUN_TS_DEFINITION.test(line)) {
      definitionDepth = Math.max(0, definitionDepth + braceDelta(line));
      return;
    }
    if (/^\s*#/.test(line) || !ROUTE_HINT.test(line)) return;
    const found = [...line.matchAll(TS_ROUTE)].map((m) => m[2] as string);
    if (found.length === 0) {
      unparsed.push(`line ${index + 1}: cannot parse the TypeScript route in: ${line.trim()}`);
    }
    names.push(...found);
  });
  return { names, unparsed };
}

export function routerProblems(router: string, progress: readonly ProgressEntry[]): string[] {
  const { names, unparsed } = scanRoutes(router);
  const routed = names.flatMap((name) => {
    const entry = progress.find((e) => e.command === name || e.aliases.includes(name));
    if (!entry) return [`${name} is routed to TypeScript but has no progress entry.`];
    return READY.has(entry.status)
      ? []
      : [
          `${name} is routed to TypeScript but its progress status is '${entry.status}' (needs parity-green).`,
        ];
  });
  return [...unparsed, ...routed];
}

function entryFileProblems(entry: ProgressEntry, root: string): string[] {
  const issues: string[] = [];
  const isSentinel = entry.script === "ts-native";
  const scriptPath = join(root, "scripts", entry.script);
  if (entry.status === "ts-native") {
    if (!isSentinel) {
      issues.push(`${entry.command}: status is 'ts-native' but script is '${entry.script}'.`);
    }
    if (entry.parity !== null) {
      issues.push(`${entry.command}: status is 'ts-native' but parity is '${entry.parity}'.`);
    }
    return issues;
  }
  if (isSentinel) {
    issues.push(`${entry.command}: script is 'ts-native' but status is '${entry.status}'.`);
  } else if (entry.status === "bash-deleted" && existsSync(scriptPath)) {
    issues.push(
      `${entry.command}: status is 'bash-deleted' but scripts/${entry.script} still exists.`,
    );
  } else if (entry.status !== "bash-deleted" && !existsSync(scriptPath)) {
    issues.push(
      `${entry.command}: status is '${entry.status}' but scripts/${entry.script} is missing.`,
    );
  }
  if (entry.parity !== null && !existsSync(join(root, entry.parity))) {
    issues.push(`${entry.command}: parity suite '${entry.parity}' is missing.`);
  }
  return issues;
}

/** Checks that every progress entry's status matches the bash/parity files on disk. */
export function progressFileProblems(
  progress: readonly ProgressEntry[],
  root: string = ROOT,
): string[] {
  return progress.flatMap((entry) => entryFileProblems(entry, root));
}

/** Checks that every registered TS CLI command has a progress entry and a router line. */
export function registryProblems(
  router: string,
  progress: readonly ProgressEntry[],
  commandNames: readonly string[],
): string[] {
  const routed = new Set(scanRoutes(router).names);
  const issues: string[] = [];
  for (const name of commandNames) {
    if (!progress.some((e) => e.command === name)) {
      issues.push(`${name} is registered in src/cli/commands but missing from progress.json.`);
    }
    if (!routed.has(name)) {
      issues.push(`${name} is registered in src/cli/commands but not routed in scripts/sw.`);
    }
  }
  return issues;
}

function lineCount(filePath: string): number {
  if (!existsSync(filePath)) return 0;
  const text = readFileSync(filePath, "utf8");
  return text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** Summarizes ported vs remaining bash commands and LOC, separate from ts-native commands. */
export function formatProgressSummary(
  progress: readonly ProgressEntry[],
  root: string = ROOT,
): string {
  const counts = { bash: 0, porting: 0, "parity-green": 0, "bash-deleted": 0, "ts-native": 0 };
  const portedScripts = new Set<string>();
  const remainingScripts = new Set<string>();
  for (const entry of progress) {
    counts[entry.status]++;
    if (entry.script === "ts-native") continue;
    if (entry.status === "parity-green") portedScripts.add(entry.script);
    if (entry.status === "bash" || entry.status === "porting") remainingScripts.add(entry.script);
  }
  const sumLoc = (names: Set<string>) =>
    [...names].reduce((n, s) => n + lineCount(join(root, "scripts", s)), 0);
  const bashTotal = counts.bash + counts.porting + counts["parity-green"] + counts["bash-deleted"];
  const ported = counts["parity-green"] + counts["bash-deleted"];
  return `port:check ok — ${ported}/${bashTotal} bash commands ported (${counts["parity-green"]} parity-green, ${counts["bash-deleted"]} bash-deleted, ${counts.bash} bash), ${counts["ts-native"]} ts-native; ported bash LOC: ${sumLoc(portedScripts)}, remaining bash command LOC: ${sumLoc(remainingScripts)}`;
}

if (import.meta.main) {
  const router = await Bun.file(ROUTER_FILE).text();
  const progress = await loadProgress();
  const problems = [
    ...routerProblems(router, progress),
    ...progressFileProblems(progress, ROOT),
    ...registryProblems(
      router,
      progress,
      commands.map((c) => c.name),
    ),
  ];
  for (const p of problems) console.error(`PORT ${p}`);
  if (problems.length === 0) console.log(formatProgressSummary(progress, ROOT));
  process.exit(problems.length ? 1 : 0);
}
