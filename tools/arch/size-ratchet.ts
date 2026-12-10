import { join, resolve } from "node:path";
import { Glob } from "bun";
import { baselineAt, risesAgainst } from "./baseline-history";
import { extractFunctions, scanFiles, scanSource } from "./size-ratchet-ast";

export const FILE_LIMIT = 300;
export const FUNCTION_LIMIT = 40;
const ROOT = resolve(import.meta.dir, "../..");
const BASELINE = join(ROOT, "tools/arch/arch-baseline.json");
const BASH_FN_RULE = "id: fn\nlanguage: Bash\nrule:\n  kind: function_definition\n";
const NO_IGNORE = ["hidden", "dot", "exclude", "global", "parent", "vcs"].flatMap((k) => [
  "--no-ignore",
  k,
]);

export interface Measurement {
  readonly file: string;
  readonly fileLines: number;
  readonly functions: { id: string; lines: number }[];
}
export interface Baseline {
  readonly files: Record<string, number>;
  readonly functions: Record<string, number>;
}
export type BaselineGroup =
  | "files"
  | "functions"
  | "dashboardFiles"
  | "dashboardFunctions"
  | "scriptFiles"
  | "scriptFunctions";
export type ScopedBaseline = Record<BaselineGroup, Record<string, number>>;
export interface ScopedMeasurements {
  readonly src: readonly Measurement[];
  readonly dashboard: readonly Measurement[];
  readonly scripts: readonly Measurement[];
}

const countLines = (text: string) => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

/**
 * Ids are `file#Scope.name` (classes, object literals and enclosing functions are scopes;
 * accessors are `get:x`/`set:x`; callbacks are `<callee-argN>`). A repeat of the same id within a
 * file gets `#2`, `#3` in source order as a last resort. An outer function's size includes the
 * lines of the functions nested inside it.
 */
export function measure(file: string, text: string): Measurement {
  return {
    file,
    fileLines: countLines(text),
    functions: extractFunctions(file, scanSource(file, text)),
  };
}

interface AstGrepMatch {
  file: string;
  text: string;
  range: { start: { line: number }; end: { line: number } };
}

/** Parses ast-grep `--json=stream` Bash `function_definition` matches into per-file function sizes. */
export function parseBashFunctions(stdout: string): Map<string, { id: string; lines: number }[]> {
  const rawByFile = new Map<string, { name: string; lines: number; start: number }[]>();
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as AstGrepMatch;
    const firstLine = m.text.split("\n")[0]?.trim() ?? "";
    const name = firstLine.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_.:-]*)/)?.[1] ?? "anon";
    const lines = m.range.end.line - m.range.start.line + 1;
    const list = rawByFile.get(m.file) ?? [];
    list.push({ name, lines, start: m.range.start.line });
    rawByFile.set(m.file, list);
  }
  const out = new Map<string, { id: string; lines: number }[]>();
  for (const [file, list] of rawByFile) {
    list.sort((a, b) => a.start - b.start);
    const seen = new Map<string, number>();
    out.set(
      file,
      list.map((fn) => {
        const n = (seen.get(fn.name) ?? 0) + 1;
        seen.set(fn.name, n);
        return { id: `${file}#${fn.name}${n > 1 ? `#${n}` : ""}`, lines: fn.lines };
      }),
    );
  }
  return out;
}

function over(
  id: string,
  size: number,
  limit: number,
  base: number | undefined,
  unit: string,
): string[] {
  if (base === undefined) {
    return size > limit
      ? [`${id} is ${size} lines (limit ${limit}). Split it into smaller ${unit}.`]
      : [];
  }
  if (size > base) {
    return [`${id} grew to ${size} lines (baseline ${base}). Baselined code may only shrink.`];
  }
  if (size <= limit) return [`remove baseline entry ${id} (now ${size} lines, within the limit)`];
  return size < base ? [`tighten baseline ${id} to ${size}`] : [];
}

function stale(known: ReadonlySet<string>, entries: Record<string, number>): string[] {
  return Object.keys(entries)
    .filter((id) => !known.has(id))
    .map((id) => `remove stale baseline entry ${id}`);
}

/** The baseline is a ratchet: over-budget code may only shrink, and entries must track reality. */
export function checkBudgets(ms: readonly Measurement[], baseline: Baseline): string[] {
  const problems = ms.flatMap((m) => [
    ...over(m.file, m.fileLines, FILE_LIMIT, baseline.files[m.file], "files"),
    ...m.functions.flatMap((f) =>
      over(f.id, f.lines, FUNCTION_LIMIT, baseline.functions[f.id], "functions"),
    ),
  ]);
  return [
    ...problems,
    ...stale(new Set(ms.map((m) => m.file)), baseline.files),
    ...stale(new Set(ms.flatMap((m) => m.functions.map((f) => f.id))), baseline.functions),
  ];
}

const SCOPES: readonly [
  key: keyof ScopedMeasurements,
  filesGroup: BaselineGroup,
  functionsGroup: BaselineGroup,
][] = [
  ["src", "files", "functions"],
  ["dashboard", "dashboardFiles", "dashboardFunctions"],
  ["scripts", "scriptFiles", "scriptFunctions"],
];

export function checkScopedBudgets(
  scoped: ScopedMeasurements,
  baseline: Partial<ScopedBaseline>,
): string[] {
  const problems: string[] = [];
  for (const [scopeKey, filesGroup, functionsGroup] of SCOPES) {
    const files = baseline[filesGroup];
    const functions = baseline[functionsGroup];
    if (!files) problems.push(`baseline missing group ${filesGroup}`);
    if (!functions) problems.push(`baseline missing group ${functionsGroup}`);
    if (files && functions) {
      problems.push(...checkBudgets(scoped[scopeKey], { files, functions }));
    }
  }
  return problems;
}

function sortedRecord(rec: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(rec).sort()) out[k] = rec[k] ?? 0;
  return out;
}

function nextEntries(
  current: Record<string, number>,
  existing: Record<string, number> | undefined,
  errors: string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, size] of Object.entries(sortedRecord(current))) {
    const base = existing?.[id];
    if (existing && base === undefined) {
      errors.push(`refusing to baseline new violation ${id} (${size} lines)`);
    } else if (base !== undefined && size > base) {
      errors.push(`refusing to raise baseline ${id} from ${base} to ${size}`);
    } else out[id] = size;
  }
  return out;
}

function overBudgetOf(ms: readonly Measurement[]): Baseline {
  const files: Record<string, number> = {};
  const functions: Record<string, number> = {};
  for (const m of ms) {
    if (m.fileLines > FILE_LIMIT) files[m.file] = m.fileLines;
    for (const f of m.functions) if (f.lines > FUNCTION_LIMIT) functions[f.id] = f.lines;
  }
  return { files, functions };
}

/** With no existing baseline, records everything over budget. Otherwise it may only tighten or prune. */
export function nextBaseline(
  ms: readonly Measurement[],
  existing: Baseline | undefined,
): { baseline: Baseline } | { errors: string[] } {
  const current = overBudgetOf(ms);
  const errors: string[] = [];
  const baseline = {
    files: nextEntries(current.files, existing?.files, errors),
    functions: nextEntries(current.functions, existing?.functions, errors),
  };
  return errors.length > 0 ? { errors } : { baseline };
}

/**
 * Seeds any newly covered group missing from `existing`; for groups already present, may only
 * tighten or prune.
 */
export function nextScopedBaseline(
  scoped: ScopedMeasurements,
  existing: Partial<ScopedBaseline> | undefined,
): { baseline: ScopedBaseline } | { errors: string[] } {
  const errors: string[] = [];
  const result: Partial<ScopedBaseline> = {};
  for (const [scopeKey, filesGroup, functionsGroup] of SCOPES) {
    const current = overBudgetOf(scoped[scopeKey]);
    result[filesGroup] = nextEntries(current.files, existing?.[filesGroup], errors);
    result[functionsGroup] = nextEntries(current.functions, existing?.[functionsGroup], errors);
  }
  return errors.length > 0 ? { errors } : { baseline: result as ScopedBaseline };
}

async function measureTsGlob(
  pattern: string,
  exclude: (file: string) => boolean,
): Promise<Measurement[]> {
  const files: string[] = [];
  for await (const file of new Glob(pattern).scan(ROOT)) {
    if (!exclude(file)) files.push(file);
  }
  files.sort((a, b) => a.localeCompare(b));
  const byFile = scanFiles(files);
  return Promise.all(
    files.map(async (file) => ({
      file,
      fileLines: countLines(await Bun.file(join(ROOT, file)).text()),
      functions: extractFunctions(file, byFile.get(file) ?? []),
    })),
  );
}

async function measureBashScripts(): Promise<Measurement[]> {
  const files: string[] = [];
  for await (const file of new Glob("scripts/**/*.sh").scan(ROOT)) {
    if (file.endsWith("-test.sh") || /^scripts\/test-/.test(file)) continue;
    files.push(file);
  }
  if (await Bun.file(join(ROOT, "scripts/sw")).exists()) files.push("scripts/sw");
  files.sort();
  if (files.length === 0) return [];
  const proc = Bun.spawn(
    [
      join(ROOT, "node_modules/.bin/ast-grep"),
      "scan",
      "--inline-rules",
      BASH_FN_RULE,
      "--json=stream",
      "--color=never",
      ...NO_IGNORE,
      ...files,
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 && stdout.trim() === "") {
    throw new Error(`ast-grep bash function scan failed (exit ${code}):\n${stderr}`);
  }
  const fnsByFile = parseBashFunctions(stdout);
  const out: Measurement[] = [];
  for (const file of files) {
    const text = await Bun.file(join(ROOT, file)).text();
    out.push({ file, fileLines: countLines(text), functions: fnsByFile.get(file) ?? [] });
  }
  return out;
}

async function measureAllScopes(): Promise<ScopedMeasurements> {
  const [src, dashboard, scripts] = await Promise.all([
    measureTsGlob("src/**/*.ts", (f) => f.endsWith(".test.ts")),
    measureTsGlob(
      "dashboard/**/*.{ts,tsx}",
      (f) =>
        f.endsWith(".test.ts") ||
        f.endsWith(".test.tsx") ||
        f.startsWith("dashboard/public/") ||
        f.startsWith("dashboard/coverage/") ||
        f.startsWith("dashboard/node_modules/"),
    ),
    measureBashScripts(),
  ]);
  return { src, dashboard, scripts };
}

if (import.meta.main) {
  const scoped = await measureAllScopes();
  const baselineFile = Bun.file(BASELINE);
  const existing = (await baselineFile.exists())
    ? ((await baselineFile.json()) as Partial<ScopedBaseline>)
    : undefined;
  const at = Bun.argv.indexOf("--against");
  if (at > 0) {
    // Anti-laundering (ADR-0008): the baseline may not gain or raise an entry vs the merge base.
    const ref = Bun.argv[at + 1] ?? "origin/main";
    const base = baselineAt(ref, "tools/arch/arch-baseline.json", ROOT) ?? {};
    const head: Record<string, Record<string, number>> = {};
    for (const [k, v] of Object.entries(existing ?? {})) {
      if (v) head[k] = v;
    }
    const rises = risesAgainst(base, head);
    for (const r of rises)
      console.error(`F7 ${r}. Baselines may not grow; split the code instead.`);
    if (rises.length > 0) process.exit(1);
  }
  if (Bun.argv.includes("--write-baseline")) {
    const next = nextScopedBaseline(scoped, existing);
    if ("errors" in next) {
      for (const e of next.errors) console.error(`F7 ${e}`);
      process.exit(1);
    }
    await Bun.write(BASELINE, `${JSON.stringify(next.baseline, null, 2)}\n`);
  } else {
    if (!existing) {
      console.error("F7 baseline missing. Run: bun tools/arch/size-ratchet.ts --write-baseline");
      process.exit(1);
    }
    const problems = checkScopedBudgets(scoped, existing);
    for (const p of problems) console.error(`F7 ${p}`);
    process.exit(problems.length ? 1 : 0);
  }
}
