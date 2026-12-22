/**
 * Maps every CLI command to the source files that implement it: the command file, the use cases it
 * imports through a context's index.ts, and what those files import inside `src/contexts`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const IMPORT = /(?:import|export)\s+(type\s+)?(\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+"(\.[^"]+)"/g;
const EXPORTED = /export\s+(?:async\s+)?(?:function\*?|const|class|let|enum)\s+(\w+)/g;

interface Link {
  readonly names: readonly string[] | "*";
  readonly path: string;
}

export const rel = (path: string): string => relative(ROOT, path);

function resolveModule(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  return (
    [base, `${base}.ts`, join(base, "index.ts")].find((p) => p.endsWith(".ts") && existsSync(p)) ??
    null
  );
}

const linksOf = memo((file: string): readonly Link[] => {
  const links: Link[] = [];
  for (const [, typeOnly, names = "", spec = ""] of readFileSync(file, "utf8").matchAll(IMPORT)) {
    const path = typeOnly ? null : resolveModule(file, spec);
    if (path) links.push({ path, names: names.startsWith("*") ? "*" : valueNames(names) });
  }
  return links.filter((l) => l.names === "*" || l.names.length > 0);
});

function valueNames(braces: string): string[] {
  return braces
    .slice(1, -1)
    .split(",")
    .map((n) => n.trim())
    .filter((n) => n !== "" && !n.startsWith("type "))
    .map((n) => n.split(/\s+as\s+/)[0] ?? n);
}

const ownExports = memo(
  (file: string): ReadonlySet<string> =>
    new Set([...readFileSync(file, "utf8").matchAll(EXPORTED)].map((m) => m[1] ?? "")),
);

/** The file that defines `name`, followed through the barrel at `file`. */
function definingFile(file: string, name: string, seen = new Set<string>()): string | null {
  if (seen.has(file)) return null;
  seen.add(file);
  if (ownExports(file).has(name)) return file;
  for (const link of linksOf(file)) {
    if (link.names !== "*" && !link.names.includes(name)) continue;
    const found = definingFile(link.path, name, seen);
    if (found) return found;
  }
  return null;
}

/** Every source file reachable from `queue` without entering adapters or another CLI command. */
function reachable(queue: string[]): readonly string[] {
  const seen = new Set<string>();
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const link of linksOf(file)) queue.push(...targets(link));
  }
  return [...seen].map(rel).sort((a, b) => a.localeCompare(b));
}

const COMMANDS_DIR = join(ROOT, "src/cli/commands");
const COMMAND = /export const \w+: Command = \{\s*name: "([^"]+)"[\s\S]*?\n\};/g;

/**
 * The files behind each command, by command name. Several commands can share one file (the v16 to
 * v18 packs), so such a command counts only the imports its own definition mentions.
 */
export function commandSources(): ReadonlyMap<string, readonly string[]> {
  const sources = new Map<string, readonly string[]>();
  for (const name of readdirSync(COMMANDS_DIR).filter((f) => !f.includes(".test."))) {
    const file = join(COMMANDS_DIR, name);
    const found = [...readFileSync(file, "utf8").matchAll(COMMAND)];
    for (const [body, command = ""] of found) {
      sources.set(command, found.length === 1 ? reachable([file]) : sharedFileSources(file, body));
    }
  }
  return sources;
}

function sharedFileSources(file: string, body: string): readonly string[] {
  const used = linksOf(file).map((link) => ({
    path: link.path,
    names: link.names === "*" ? link.names : link.names.filter((n) => body.includes(n)),
  }));
  return [rel(file), ...reachable(used.filter((l) => l.names.length > 0).flatMap(targets))];
}

function targets(link: Link): string[] {
  if (!link.path.endsWith("/index.ts") || link.names === "*") return [link.path];
  return link.names.map((n) => definingFile(link.path, n)).filter((p) => p !== null);
}

function memo<T>(fn: (key: string) => T): (key: string) => T {
  const cache = new Map<string, T>();
  return (key) => {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const value = fn(key);
    cache.set(key, value);
    return value;
  };
}
