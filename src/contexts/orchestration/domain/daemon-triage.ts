import { rateDifference } from "../../../shared/kernel/odds";
export interface DaemonIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly createdAt?: string;
  readonly repo?: string;
}

/** How big an issue is; the application layer asks the intelligence context (ADR-0069). */
export type IssueEffort = "xs" | "s" | "m" | "l" | "xl";

export interface TriageSignals {
  readonly effort: IssueEffort;
  readonly nowEpochSec: number;
  readonly isBlocked?: boolean;
  readonly blocksOthers?: boolean;
  readonly priorMemoryResult?: "success" | "failure" | null;
}

export interface TriageBreakdown {
  readonly score: number;
  readonly priority: number;
  readonly age: number;
  readonly complexity: number;
  readonly dependency: number;
  readonly type: number;
  readonly memory: number;
}

export interface TemplateWeight {
  readonly sampleSize: number;
  readonly successRate: number;
}

export interface QualityMemory {
  readonly avgScore: number;
  readonly criticalFindings: number;
}

export interface TemplateSelectionInput {
  readonly autoTemplate: boolean;
  readonly defaultTemplate: string;
  readonly labels: readonly string[];
  readonly templateMap: Readonly<Record<string, string>>;
  readonly quality?: QualityMemory | null;
  readonly weights?: Readonly<Record<string, TemplateWeight>>;
}

const DEP_RE = /(?:depends on|blocked by|after) #(\d+)/gi;

/** Extracts referenced dependency issue numbers from issue text. */
export function extractIssueDependencies(text: string): number[] {
  const nums = new Set<number>();
  for (const m of text.matchAll(DEP_RE)) {
    const n = Number.parseInt(m[1] ?? "", 10);
    if (Number.isFinite(n) && n > 0) nums.add(n);
  }
  return [...nums].sort((a, b) => a - b);
}

function priorityScore(labels: readonly string[]): number {
  const lower = labels.map((l) => l.toLowerCase().replace(/^priority\s*[/:]\s*/, ""));
  if (lower.some((l) => l.includes("urgent") || l.includes("p0"))) return 30;
  if (lower.some((l) => l === "high" || l.includes("p1"))) return 20;
  if (lower.some((l) => l.includes("normal") || l.includes("p2"))) return 10;
  if (lower.some((l) => l === "low" || l.includes("p3"))) return 5;
  return 0;
}

function ageScore(createdAt: string | undefined, nowEpochSec: number): number {
  if (!createdAt) return 0;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return 0;
  const ageSecs = nowEpochSec - Math.floor(createdMs / 1000);
  if (ageSecs > 604800) return 15;
  if (ageSecs > 259200) return 10;
  if (ageSecs > 86400) return 5;
  return 0;
}

/** Quick work goes first. */
const SIZE_POINTS: Readonly<Record<IssueEffort, number>> = { xs: 20, s: 15, m: 10, l: 5, xl: 0 };

function typeScore(labels: readonly string[]): number {
  const lower = labels.map((l) => l.toLowerCase());
  if (lower.some((l) => l.includes("security") || l.includes("bug"))) return 10;
  if (lower.some((l) => l.includes("feature") || l.includes("enhancement"))) return 5;
  return 0;
}

function memoryFor(signals: TriageSignals) {
  if (signals.priorMemoryResult === "success") return 10;
  if (signals.priorMemoryResult === "failure") return -5;
  return 0;
}

function dependencyFor(signals: TriageSignals) {
  if (signals.blocksOthers) return 15;
  if (signals.isBlocked) return -15;
  return 0;
}

/** Scores an issue 0-100 across priority, age, complexity, dependencies, type, and memory. */
export function scoreIssue(issue: DaemonIssue, signals: TriageSignals): TriageBreakdown {
  const priority = priorityScore(issue.labels);
  const age = ageScore(issue.createdAt, signals.nowEpochSec);
  const complexity = SIZE_POINTS[signals.effort];
  const dependency = dependencyFor(signals);
  const type = typeScore(issue.labels);
  const memory = memoryFor(signals);
  const raw = priority + age + complexity + dependency + type + memory;
  const score = Math.max(0, Math.min(100, raw));
  return { score, priority, age, complexity, dependency, type, memory };
}

/** Sorts issues by configured priority label order (earliest matching priority label wins). */
export function sortByPriority<T extends { readonly labels: readonly string[] }>(
  issues: readonly T[],
  priorityLabels: readonly string[],
): T[] {
  const rank = (labels: readonly string[]): number => {
    const set = new Set(labels.map((l) => l.toLowerCase()));
    const idx = priorityLabels.findIndex((p) => set.has(p.toLowerCase()));
    return idx === -1 ? 999 : idx;
  };
  return [...issues].sort((a, b) => rank(a.labels) - rank(b.labels));
}

/**
 * An issue that somebody else has, or that a person must let in first (docs/safety-runbook.md).
 * `auto_watch` lets in what a patrol filed.
 */
export function isHeld(
  labels: readonly string[],
  patrol: { readonly label: string; readonly autoWatch: boolean },
): boolean {
  const held = ["in-progress", "shipwright-stuck", ...(patrol.autoWatch ? [] : [patrol.label])];
  return labels.some((l) => held.includes(l));
}

/** True when any label matches the configured priority-lane labels. */
export function isPriorityLaneIssue(
  labels: readonly string[],
  priorityLaneLabels: readonly string[],
): boolean {
  const set = new Set(priorityLaneLabels.map((l) => l.toLowerCase()));
  return labels.some((l) => set.has(l.toLowerCase()));
}

function matchTemplateMap(
  labels: readonly string[],
  templateMap: Readonly<Record<string, string>>,
): string | null {
  const joined = labels.join(",").toLowerCase();
  for (const [pattern, template] of Object.entries(templateMap)) {
    const parts = pattern
      .split("|")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (parts.some((p) => joined.includes(p))) return template;
  }
  return null;
}

/** These build without a plan and without a review, so only a person's `template_map` chooses them. */
const WITHOUT_REVIEW = new Set(["fast", "hotfix"]);
const MIN_RUNS = 3;

const asRate = ({ sampleSize, successRate }: TemplateWeight) => ({
  wins: Math.round(sampleSize * successRate),
  runs: sampleSize,
});

/** The template that did best in earlier runs, when luck cannot explain that it did better than the default. */
function learnedTemplate({ weights, defaultTemplate }: TemplateSelectionInput): string | null {
  if (!weights) return null;
  const usual = weights[defaultTemplate];
  const [best] = Object.entries(weights)
    .filter(([name, w]) => w.sampleSize >= MIN_RUNS && !WITHOUT_REVIEW.has(name))
    .sort(([, a], [, b]) => b.successRate - a.successRate);
  if (!best || !usual || usual.sampleSize < MIN_RUNS) return null;
  return rateDifference(asRate(best[1]), asRate(usual)).low > 0 ? best[0] : null;
}

/** More checks after bad recent work. Good recent work never takes checks away. */
function templateForQuality({ quality }: TemplateSelectionInput): string | null {
  if (!quality) return null;
  if (quality.criticalFindings > 0) return "enterprise";
  return quality.avgScore < 60 ? "full" : null;
}

/**
 * The template for an issue: the person's `template_map`, then what recent work asks for, then what
 * did best before, then the default. The triage score says how pressing an issue is,
 * not how carefully to build it, so it plays no part. The router sizes the team (ADR-0060).
 */
export function selectPipelineTemplate(input: TemplateSelectionInput): string {
  if (!input.autoTemplate) return input.defaultTemplate;
  return (
    matchTemplateMap(input.labels, input.templateMap) ||
    templateForQuality(input) ||
    learnedTemplate(input) ||
    input.defaultTemplate
  );
}
