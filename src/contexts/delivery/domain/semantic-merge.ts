/**
 * Pure F1 Pre-Merge Cross-Worker Semantic Merge-Conflict Detector
 * (arXiv:2611.02285, Nov 2026 + arXiv:2605.20563).
 *
 * Catches semantic conflicts between parallel DAG workers even when their edited file sets are
 * 100% textually disjoint: Worker A removes an export, changes a function's required arity, or
 * removes an interface field while Worker B's added code calls or accesses that symbol.
 */

export type SemanticConflictKind = "removed_export" | "arity_change" | "field_removed";

export interface ExportedContractChange {
  readonly workerId: string;
  readonly symbol: string;
  readonly kind: SemanticConflictKind;
  readonly detail: string;
  readonly oldRequired?: number;
  readonly newRequired?: number;
}

export interface SemanticMergeConflict {
  readonly producerWorker: string;
  readonly consumerWorker: string;
  readonly symbol: string;
  readonly kind: SemanticConflictKind;
  readonly evidence: string;
}

export interface DiffCarrier {
  readonly nodeId: string;
  readonly diff: string;
}

const EXPORT_FN_RE = /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/;
const EXPORT_SYM_RE = /^\s*export\s+(?:const|type|interface|class)\s+([A-Za-z_]\w*)\b/;
const FIELD_DECL_RE = /^\s+(?:readonly\s+)?([a-z]\w{2,})\??\s*:[^;={]+;/;
const NOISE_FIELDS = new Set(["return", "const", "case", "default", "export", "import"]);

function splitDiffLines(diff: string): { readonly removed: string[]; readonly added: string[] } {
  const removed: string[] = [];
  const added: string[] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("-") && !line.startsWith("---")) removed.push(line.slice(1));
    else if (line.startsWith("+") && !line.startsWith("+++")) added.push(line.slice(1));
  }
  return { removed, added };
}

function countParams(rawParams: string): { readonly required: number; readonly total: number } {
  const trimmed = rawParams.trim();
  if (!trimmed) return { required: 0, total: 0 };
  const parts = trimmed
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  let required = 0;
  for (const p of parts) {
    if (!p.includes("?") && !p.includes("=") && !p.startsWith("...")) required += 1;
  }
  return { required, total: parts.length };
}

function extractFunctions(
  lines: readonly string[],
): Map<string, { required: number; total: number }> {
  const map = new Map<string, { required: number; total: number }>();
  for (const line of lines) {
    const m = EXPORT_FN_RE.exec(line);
    if (m?.[1]) map.set(m[1], countParams(m[2] ?? ""));
  }
  return map;
}

function extractNamedExports(lines: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const line of lines) {
    const m = EXPORT_SYM_RE.exec(line);
    if (m?.[1]) set.add(m[1]);
  }
  return set;
}

function extractFields(lines: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const line of lines) {
    const m = FIELD_DECL_RE.exec(line);
    if (m?.[1] && !NOISE_FIELDS.has(m[1])) set.add(m[1]);
  }
  return set;
}

function collectFunctionChanges(
  workerId: string,
  remFns: ReadonlyMap<string, { required: number; total: number }>,
  addFns: ReadonlyMap<string, { required: number; total: number }>,
  out: ExportedContractChange[],
): void {
  for (const [name, oldSig] of remFns) {
    const newSig = addFns.get(name);
    if (!newSig) {
      out.push({
        workerId,
        symbol: name,
        kind: "removed_export",
        detail: `removed exported function ${name}()`,
      });
    } else if (newSig.required !== oldSig.required || newSig.total < oldSig.required) {
      out.push({
        workerId,
        symbol: name,
        kind: "arity_change",
        detail: `${name}() required params changed ${oldSig.required} -> ${newSig.required}`,
        oldRequired: oldSig.required,
        newRequired: newSig.required,
      });
    }
  }
}

/** Extracts breaking exported contract changes (removed exports, arity changes, removed fields) from a worker diff. */
export function extractContractChanges(
  workerId: string,
  diff: string,
): readonly ExportedContractChange[] {
  const { removed, added } = splitDiffLines(diff);
  const out: ExportedContractChange[] = [];
  const addFns = extractFunctions(added);
  collectFunctionChanges(workerId, extractFunctions(removed), addFns, out);
  const addSyms = extractNamedExports(added);
  for (const sym of extractNamedExports(removed)) {
    if (!addSyms.has(sym) && !addFns.has(sym)) {
      out.push({ workerId, symbol: sym, kind: "removed_export", detail: `removed export ${sym}` });
    }
  }
  const addFields = extractFields(added);
  for (const field of extractFields(removed)) {
    if (!addFields.has(field)) {
      out.push({
        workerId,
        symbol: field,
        kind: "field_removed",
        detail: `removed interface/type field .${field}`,
      });
    }
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function patternFor(change: ExportedContractChange, sym: string) {
  if (change.kind === "field_removed") return new RegExp(`\\.${sym}\\b|\\{\\s*[^}]*\\b${sym}\\b`);
  if (change.kind === "arity_change") return new RegExp(`\\b${sym}\\s*\\(`);
  return new RegExp(`\\b${sym}\\b`);
}

function consumerUsesChange(
  addedLines: readonly string[],
  change: ExportedContractChange,
): string | null {
  const sym = escapeRegExp(change.symbol);
  const pattern = patternFor(change, sym);
  for (const line of addedLines) {
    if (pattern.test(line)) return line.trim().slice(0, 120);
  }
  return null;
}

/**
 * Detects cross-worker semantic merge conflicts across disjoint unified diffs before merge.
 * Returns concrete producer->consumer conflicts whenever one worker breaks a contract another adds calls to.
 */
interface WorkerChanges {
  readonly nodeId: string;
  readonly changes: ReturnType<typeof extractContractChanges>;
  readonly added: ReturnType<typeof splitDiffLines>["added"];
}

/** Where one worker still uses what another one changed. */
function conflictsBetween(
  producer: WorkerChanges,
  consumer: WorkerChanges,
): readonly SemanticMergeConflict[] {
  return producer.changes.flatMap((change) => {
    const line = consumerUsesChange(consumer.added, change);
    if (!line) return [];
    return {
      producerWorker: producer.nodeId,
      consumerWorker: consumer.nodeId,
      symbol: change.symbol,
      kind: change.kind,
      evidence: `${producer.nodeId} ${change.detail}, while ${consumer.nodeId} adds "${line}"`,
    };
  });
}

export function detectSemanticMergeConflicts(
  patches: readonly DiffCarrier[],
): readonly SemanticMergeConflict[] {
  const workers = patches.map((p) => ({
    nodeId: p.nodeId,
    changes: extractContractChanges(p.nodeId, p.diff),
    added: splitDiffLines(p.diff).added,
  }));
  const found = new Map<string, SemanticMergeConflict>();
  for (const producer of workers) {
    for (const consumer of workers.filter((w) => w.nodeId !== producer.nodeId)) {
      for (const c of conflictsBetween(producer, consumer)) {
        const key = `${c.producerWorker}|${c.consumerWorker}|${c.symbol}|${c.kind}`;
        if (!found.has(key)) found.set(key, c);
      }
    }
  }
  return [...found.values()];
}
