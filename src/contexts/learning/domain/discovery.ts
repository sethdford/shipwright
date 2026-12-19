/**
 * Pure domain logic for `shipwright discovery` (F1 — zero I/O).
 */

export interface DiscoveryEntry {
  readonly id: string;
  readonly ts: string;
  readonly ts_epoch: number;
  readonly category: string;
  readonly file_pattern: string;
  readonly summary: string;
  readonly details: string;
  readonly priority: string;
}

export interface ConsumptionRecord {
  readonly discovery_id: string;
  readonly consumed_by: Array<{
    readonly pipeline_id: string;
    readonly ts: string;
    readonly helpful: boolean;
  }>;
  readonly consumption_count: number;
  readonly helpful_count: number;
}

function normalizePattern(p: string): string {
  return p.trim().replace(/^\.\//, "");
}

function patternPrefix(p: string): string {
  const star = p.indexOf("*");
  const base = star >= 0 ? p.slice(0, star) : p;
  const slash = base.lastIndexOf("/");
  return slash >= 0 ? base.slice(0, slash + 1) : base;
}

export function patternsOverlap(a: string, b: string): boolean {
  const na = normalizePattern(a);
  const nb = normalizePattern(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const pa = patternPrefix(na);
  const pb = patternPrefix(nb);
  if (!pa || !pb) return false;
  return na.startsWith(pb) || nb.startsWith(pa);
}

export function prioritizeDiscovery(category: string, severity = "medium"): string {
  const cat = category.toLowerCase();
  const sev = severity.toLowerCase();
  if (cat === "security" || sev === "critical" || (cat === "bug" && sev === "high")) return "P0";
  if (sev === "high" || cat === "breaking" || cat === "regression") return "P1";
  if (cat === "info" || cat === "style" || sev === "low") return "P3";
  return "P2";
}

export function computeDiscoveryConfidence(
  evidenceCount: number,
  freshnessScore: number,
  corroborationScore: number,
): number {
  const ev = Math.min(100, Math.max(0, evidenceCount * 15));
  const raw = Math.round(ev * 0.3 + freshnessScore * 0.35 + corroborationScore * 0.35);
  return Math.min(100, Math.max(0, raw));
}
