import { trimChars } from "../../../shared/kernel/text";

/**
 * Temporal Code-Failure Graph (Frontier 2027 P4).
 * Links files and symbols to recurring failure classes, surviving mutants,
 * and procedural skill compilation candidates. Pure domain (F1).
 */

export interface FailureGraphEvent {
  readonly ts?: string;
  readonly runId?: string;
  readonly file?: string;
  readonly symbol?: string;
  readonly failureClass?: string;
  readonly survivingMutants?: number;
  readonly resolved?: boolean;
}

export interface FailureNode {
  readonly key: string;
  readonly file: string;
  readonly symbol?: string;
  readonly occurrences: number;
  readonly unresolvedCount: number;
  readonly failureClasses: Readonly<Record<string, number>>;
  readonly survivingMutants: number;
  readonly riskScore: number;
  readonly lastSeen?: string;
}

export interface SkillCompilationCandidate {
  readonly key: string;
  readonly file: string;
  readonly dominantFailureClass: string;
  readonly occurrences: number;
  readonly suggestedSkillName: string;
  readonly rationale: string;
}

export interface FailureGraphReport {
  readonly totalEvents: number;
  readonly nodes: readonly FailureNode[];
  readonly skillCandidates: readonly SkillCompilationCandidate[];
  readonly hotFiles: readonly string[];
}

interface MutableNode {
  file: string;
  symbol?: string;
  occurrences: number;
  unresolvedCount: number;
  failureClasses: Record<string, number>;
  survivingMutants: number;
  lastSeen?: string;
}

function slugify(value: string): string {
  return trimChars(value.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-").slice(0, 32);
}

function dominantClass(counts: Readonly<Record<string, number>>): string {
  let best = "unknown";
  let max = -1;
  for (const [k, v] of Object.entries(counts)) {
    if (v > max || (v === max && k < best)) {
      best = k;
      max = v;
    }
  }
  return best;
}

function computeRiskScore(node: MutableNode): number {
  const base = node.occurrences * 15;
  const unresolved = node.unresolvedCount * 12;
  const mutants = node.survivingMutants * 8;
  return Math.min(100, base + unresolved + mutants);
}

function upsertEvent(map: Map<string, MutableNode>, ev: FailureGraphEvent): void {
  const file = ev.file?.trim();
  if (!file) return;
  const symbol = ev.symbol?.trim() || undefined;
  const key = symbol ? `${file}#${symbol}` : file;
  let node = map.get(key);
  if (!node) {
    node = {
      file,
      symbol,
      occurrences: 0,
      unresolvedCount: 0,
      failureClasses: {},
      survivingMutants: 0,
    };
    map.set(key, node);
  }
  node.occurrences += 1;
  if (ev.resolved === false) node.unresolvedCount += 1;
  const cls = ev.failureClass?.trim() || "unclassified";
  node.failureClasses[cls] = (node.failureClasses[cls] ?? 0) + 1;
  if (typeof ev.survivingMutants === "number" && ev.survivingMutants > 0) {
    node.survivingMutants += ev.survivingMutants;
  }
  if (ev.ts && (!node.lastSeen || ev.ts > node.lastSeen)) {
    node.lastSeen = ev.ts;
  }
}

export function buildFailureGraph(
  events: readonly FailureGraphEvent[],
  options?: { readonly minSkillOccurrences?: number },
): FailureGraphReport {
  const threshold = Math.max(2, options?.minSkillOccurrences ?? 3);
  const map = new Map<string, MutableNode>();
  for (const ev of events) upsertEvent(map, ev);

  const nodes: FailureNode[] = [...map.entries()]
    .map(([key, n]) => ({
      key,
      file: n.file,
      ...(n.symbol ? { symbol: n.symbol } : {}),
      occurrences: n.occurrences,
      unresolvedCount: n.unresolvedCount,
      failureClasses: { ...n.failureClasses },
      survivingMutants: n.survivingMutants,
      riskScore: computeRiskScore(n),
      ...(n.lastSeen ? { lastSeen: n.lastSeen } : {}),
    }))
    .sort((a, b) => b.riskScore - a.riskScore || b.occurrences - a.occurrences);

  const skillCandidates: SkillCompilationCandidate[] = nodes
    .filter((n) => n.occurrences >= threshold)
    .map((n) => {
      const cls = dominantClass(n.failureClasses);
      const baseName = slugify(n.file.split("/").pop() ?? n.file);
      return {
        key: n.key,
        file: n.file,
        dominantFailureClass: cls,
        occurrences: n.occurrences,
        suggestedSkillName: `fix-${slugify(cls)}-${baseName}`,
        rationale: `${n.occurrences}x recurring '${cls}' failures on ${n.key}; compile deterministic checker/skill to eliminate LLM retries.`,
      };
    });

  const hotFiles = [...new Set(nodes.slice(0, 5).map((n) => n.file))];
  return { totalEvents: events.length, nodes, skillCandidates, hotFiles };
}

export function renderFailureGraph(report: FailureGraphReport): string {
  const lines = [
    `Temporal Code-Failure Graph (${report.totalEvents} events, ${report.nodes.length} nodes):`,
  ];
  if (report.nodes.length === 0) {
    lines.push("  No file-attributed failure nodes recorded.");
    return lines.join("\n");
  }
  for (const n of report.nodes.slice(0, 8)) {
    const cls = dominantClass(n.failureClasses);
    lines.push(
      `  risk=${String(n.riskScore).padStart(3)}  ${n.key}  (${n.occurrences}x, top=${cls}, mutants=${n.survivingMutants})`,
    );
  }
  if (report.skillCandidates.length > 0) {
    lines.push("Skill compilation candidates:");
    for (const c of report.skillCandidates) {
      lines.push(`  - ${c.suggestedSkillName}: ${c.rationale}`);
    }
  }
  return lines.join("\n");
}
