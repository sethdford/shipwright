import { join, resolve } from "node:path";
import { Glob } from "bun";
import { baselineAt, risesAgainst } from "./baseline-history";
import { extractFunctions, scanFiles, scanSource } from "./size-ratchet-ast";

export const FILE_LIMIT = 300;
export const FUNCTION_LIMIT = 40;
const ROOT = resolve(import.meta.dir, "../..");
const BASELINE = join(ROOT, "tools/arch/arch-baseline.json");

export interface Measurement {
  readonly file: string;
  readonly fileLines: number;
  readonly functions: { id: string; lines: number }[];
}
export interface Baseline {
  readonly files: Record<string, number>;
  readonly functions: Record<string, number>;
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

function nextEntries(
  current: Record<string, number>,
  existing: Record<string, number> | undefined,
  errors: string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, size] of Object.entries(current)) {
    const base = existing?.[id];
    if (existing && base === undefined) {
      errors.push(`refusing to baseline new violation ${id} (${size} lines)`);
    } else if (base !== undefined && size > base) {
      errors.push(`refusing to raise baseline ${id} from ${base} to ${size}`);
    } else out[id] = size;
  }
  return out;
}

/** With no existing baseline, records everything over budget. Otherwise it may only tighten or prune. */
export function nextBaseline(
  ms: readonly Measurement[],
  existing: Baseline | undefined,
): { baseline: Baseline } | { errors: string[] } {
  const files: Record<string, number> = {};
  const functions: Record<string, number> = {};
  for (const m of ms) {
    if (m.fileLines > FILE_LIMIT) files[m.file] = m.fileLines;
    for (const f of m.functions) if (f.lines > FUNCTION_LIMIT) functions[f.id] = f.lines;
  }
  const errors: string[] = [];
  const baseline = {
    files: nextEntries(files, existing?.files, errors),
    functions: nextEntries(functions, existing?.functions, errors),
  };
  return errors.length > 0 ? { errors } : { baseline };
}

async function measureAll(): Promise<Measurement[]> {
  const files: string[] = [];
  for await (const file of new Glob("src/**/*.ts").scan(ROOT)) {
    if (!file.endsWith(".test.ts")) files.push(file);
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

if (import.meta.main) {
  const ms = await measureAll();
  const baselineFile = Bun.file(BASELINE);
  const existing = (await baselineFile.exists())
    ? ((await baselineFile.json()) as Baseline)
    : undefined;
  const at = Bun.argv.indexOf("--against");
  if (at > 0) {
    // Anti-laundering (ADR-0008): the baseline may not gain or raise an entry vs the merge base.
    const ref = Bun.argv[at + 1] ?? "origin/main";
    const base = baselineAt(ref, "tools/arch/arch-baseline.json", ROOT) ?? {};
    const rises = risesAgainst(base, { ...(existing ?? { files: {}, functions: {} }) });
    for (const r of rises)
      console.error(`F7 ${r}. Baselines may not grow; split the code instead.`);
    if (rises.length > 0) process.exit(1);
  }
  if (Bun.argv.includes("--write-baseline")) {
    const next = nextBaseline(ms, existing);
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
    const problems = checkBudgets(ms, existing);
    for (const p of problems) console.error(`F7 ${p}`);
    process.exit(problems.length ? 1 : 0);
  }
}
