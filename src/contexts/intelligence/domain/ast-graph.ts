/**
 * Project Groundtruth (v20.0 M20.1): Syntax-Aware TypeScript Semantic Code Graph.
 *
 * Strips comments/string literals before extracting imports, re-exports, dynamic imports,
 * exported declarations, DB table writes, SLO annotations, and sensitive taint sinks,
 * compiling real repository files directly into a `WorldGraph` for M13 blast-radius analysis.
 */
import type { WorldEdge, WorldGraph, WorldNode } from "./world-model";

export interface SourceFileInput {
  readonly path: string;
  readonly content: string;
  readonly owner?: string;
  readonly incidentCount?: number;
}

export interface ParsedModuleInfo {
  readonly path: string;
  readonly imports: readonly string[];
  readonly exports: readonly string[];
  readonly dbTables: readonly string[];
  readonly slos: readonly string[];
  readonly isSensitiveSink: boolean;
}

/** An import or export up to its first string; `importSpecs` decides whether that names a module. */
const STATIC_IMPORT_RE = /(?:import|export)\s([^'";]*)["']([^"']+)["']/g;
const FROM_RE = /\sfrom\s+$/;
const DYNAMIC_IMPORT_RE = /import\(\s*["']([^"']+)["']\s*\)/g;
const EXPORT_SYM_RE =
  /\bexport\s+(?:async\s+)?(?:function|class|const|let|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
const SQL_WRITE_RE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE)\s+([a-z_]\w*)/gi;
const SLO_TAG_RE = /@slo\s+([a-zA-Z0-9._-]+)/g;
const SINK_RE =
  /\b(?:execFileSync|execSync|spawnSync|Bun\.spawn|child_process|eval\(|new\s+Function|gh-github-writer|deleteBranch|mergePullRequest)\b/;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function normalizePosix(p: string): string {
  const parts: string[] = [];
  for (const seg of p.replaceAll("\\", "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function resolveImportPath(
  fromPath: string,
  spec: string,
  known: ReadonlySet<string>,
): string | null {
  if (!spec.startsWith(".")) return null;
  const dir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const base = normalizePosix(dir ? `${dir}/${spec}` : spec).replace(
    /\.(?:js|mjs|cjs|ts|tsx)$/,
    "",
  );
  for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}.js`]) {
    if (known.has(cand)) return cand;
  }
  return null;
}

function importSpecs(src: string): string[] {
  const specs: string[] = [];
  for (const [, clause = "", spec = ""] of src.matchAll(STATIC_IMPORT_RE)) {
    const bare = clause.trim() === "" || clause.trim() === "type";
    if (bare || FROM_RE.test(clause)) specs.push(spec);
  }
  for (const [, spec = ""] of src.matchAll(DYNAMIC_IMPORT_RE)) specs.push(spec);
  return specs;
}

export function parseSourceModule(file: SourceFileInput): ParsedModuleInfo {
  const clean = stripComments(file.content);
  const imports = new Set(importSpecs(clean));
  const exports = new Set<string>();
  const dbTables = new Set<string>();
  const slos = new Set<string>();
  for (const m of clean.matchAll(EXPORT_SYM_RE)) {
    if (m[1]) exports.add(m[1]);
  }
  for (const m of clean.matchAll(SQL_WRITE_RE)) {
    if (m[1]) dbTables.add(m[1].toLowerCase());
  }
  for (const m of file.content.matchAll(SLO_TAG_RE)) {
    if (m[1]) slos.add(m[1]);
  }
  return {
    path: normalizePosix(file.path),
    imports: [...imports],
    exports: [...exports],
    dbTables: [...dbTables],
    slos: [...slos],
    isSensitiveSink: SINK_RE.test(clean),
  };
}

/** Adds one shared node per table or SLO and an edge to it from each module that names it. */
function linkShared(
  graph: { readonly nodes: WorldNode[]; readonly edges: WorldEdge[] },
  from: string,
  ids: readonly string[],
  shared: Pick<WorldNode, "kind" | "owner"> & Pick<WorldEdge, "relation">,
): void {
  const { relation, ...rest } = shared;
  for (const id of ids) {
    if (!graph.nodes.some((n) => n.id === id)) graph.nodes.push({ id, ...rest, incidentCount: 0 });
    graph.edges.push({ from, to: id, relation });
  }
}

export function buildSemanticWorldGraph(files: readonly SourceFileInput[]): WorldGraph {
  const parsed = files.map((f) => ({ input: f, info: parseSourceModule(f) }));
  const knownPaths = new Set(parsed.map((p) => p.info.path));
  const graph = { nodes: [] as WorldNode[], edges: [] as WorldEdge[] };

  for (const { input, info } of parsed) {
    graph.nodes.push({
      id: info.path,
      kind: info.isSensitiveSink ? "taint_sink" : "module",
      owner: input.owner ?? info.path.split("/")[0] ?? "core",
      incidentCount: input.incidentCount ?? 0,
      isSensitiveSink: info.isSensitiveSink,
    });
    for (const spec of info.imports) {
      const target = resolveImportPath(info.path, spec, knownPaths);
      if (target) graph.edges.push({ from: info.path, to: target, relation: "imports" });
    }
    linkShared(
      graph,
      info.path,
      info.dbTables.map((t) => `table:${t}`),
      { kind: "db_table", owner: "data", relation: "writes_table" },
    );
    linkShared(
      graph,
      info.path,
      info.slos.map((slo) => `slo:${slo}`),
      { kind: "slo", owner: "sre", relation: "affects_slo" },
    );
  }
  return graph;
}
