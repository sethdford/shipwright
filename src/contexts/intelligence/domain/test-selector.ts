import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * Pure F1 Semantic Affected-Test Selector.
 * Uses the reverse import dependency graph + co-located sibling matching to select the minimal
 * impacted test set, failing closed to the full suite on global config or wide blast-radius edits.
 */

export interface ImportEdge {
  /** Importing file path (e.g., `src/cli/commands/dora.ts` or `src/foo.test.ts`). */
  readonly from: string;
  /** Imported module file path (e.g., `src/contexts/observability/index.ts`). */
  readonly to: string;
}

export interface TestSelectionOptions {
  readonly maxDepth?: number;
  /** Fallback to full suite when selected ratio exceeds this threshold (default 0.35). */
  readonly maxBlastRatio?: number;
  readonly globalTriggerPatterns?: readonly RegExp[];
}

export interface AffectedTestSelection {
  readonly selectedTests: readonly string[];
  readonly directTests: readonly string[];
  readonly transitiveTests: readonly string[];
  readonly impactedModules: readonly string[];
  readonly fallbackToFullSuite: boolean;
  readonly reason: string;
  readonly estimatedTimeSavingsPct: number;
}

const DEFAULT_GLOBAL_TRIGGERS: readonly RegExp[] = [
  /^package\.json$/,
  /^bun\.lock/,
  /^tsconfig(\..+)?\.json$/,
  /^biome\.json$/,
  /^src\/shared\/kernel\//,
  /^\.github\/workflows\//,
];

const TEST_FILE_RE = /(?:\.test|\.spec)\.[cm]?[jt]sx?$|-test\.sh$/;

export function isTestFilePath(path: string): boolean {
  return TEST_FILE_RE.test(path);
}

function buildReverseAdj(edges: readonly ImportEdge[]): Map<string, Set<string>> {
  const rev = new Map<string, Set<string>>();
  for (const edge of edges) {
    let callers = rev.get(edge.to);
    if (!callers) {
      callers = new Set<string>();
      rev.set(edge.to, callers);
    }
    callers.add(edge.from);
  }
  return rev;
}

function siblingTestCandidates(filePath: string): readonly string[] {
  const stem = filePath.replace(/\.[cm]?[jt]sx?$/, "");
  if (stem === filePath) return [];
  return [`${stem}.test.ts`, `${stem}.spec.ts`, `${stem}.test.tsx`, `${stem}.spec.tsx`];
}

function collectTransitiveClosure(
  seeds: readonly string[],
  revAdj: ReadonlyMap<string, ReadonlySet<string>>,
  maxDepth: number,
): Set<string> {
  const visited = new Set<string>(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const caller of revAdj.get(node) ?? []) {
        if (!visited.has(caller)) {
          visited.add(caller);
          next.push(caller);
        }
      }
    }
    frontier = next;
  }
  return visited;
}

function fullSuiteSelection(
  allTests: readonly string[],
  impacted: readonly string[],
  reason: string,
): AffectedTestSelection {
  return {
    selectedTests: allTests,
    directTests: [],
    transitiveTests: allTests,
    impactedModules: impacted,
    fallbackToFullSuite: true,
    reason,
    estimatedTimeSavingsPct: 0,
  };
}

function findDirectTests(
  changedFiles: readonly string[],
  allFileSet: ReadonlySet<string>,
): Set<string> {
  const direct = new Set<string>();
  for (const file of changedFiles) {
    if (isTestFilePath(file)) direct.add(file);
    for (const cand of siblingTestCandidates(file)) {
      if (allFileSet.has(cand)) direct.add(cand);
    }
  }
  return direct;
}

function finalizeTestSelection(
  direct: readonly string[],
  transitive: readonly string[],
  closure: readonly string[],
  allTests: readonly string[],
  maxRatio: number,
): AffectedTestSelection {
  const selected = [...new Set([...direct, ...transitive])].sort(byCodeUnit);
  if (selected.length === 0) {
    return fullSuiteSelection(
      allTests,
      closure,
      "no impacted tests mapped; falling back to full suite",
    );
  }
  if (allTests.length > 0 && selected.length / allTests.length > maxRatio) {
    const pct = Math.round((selected.length / allTests.length) * 100);
    return fullSuiteSelection(
      allTests,
      closure,
      `blast radius ${pct}% exceeds ${Math.round(maxRatio * 100)}% cap`,
    );
  }
  const savings =
    allTests.length > 0 ? Math.round((1 - selected.length / allTests.length) * 100) : 0;
  return {
    selectedTests: selected,
    directTests: direct,
    transitiveTests: transitive,
    impactedModules: closure,
    fallbackToFullSuite: false,
    reason: `selected ${selected.length}/${allTests.length} impacted tests`,
    estimatedTimeSavingsPct: Math.max(0, savings),
  };
}

function emptySelection(totalTests: number): AffectedTestSelection {
  return {
    selectedTests: [],
    directTests: [],
    transitiveTests: [],
    impactedModules: [],
    fallbackToFullSuite: false,
    reason: "no changed files",
    estimatedTimeSavingsPct: totalTests > 0 ? 100 : 0,
  };
}

/** Selects the minimal impacted test files from `changedFiles` + import graph, failing closed. */
export function selectAffectedTests(
  changedFiles: readonly string[],
  edges: readonly ImportEdge[],
  allFiles: readonly string[],
  options: TestSelectionOptions = {},
): AffectedTestSelection {
  const allTests = allFiles.filter(isTestFilePath).sort(byCodeUnit);
  if (changedFiles.length === 0) return emptySelection(allTests.length);
  const triggers = options.globalTriggerPatterns ?? DEFAULT_GLOBAL_TRIGGERS;
  const globalHit = changedFiles.find((f) => triggers.some((re) => re.test(f)));
  if (globalHit) {
    return fullSuiteSelection(
      allTests,
      [...changedFiles].sort(byCodeUnit),
      `global trigger touched: ${globalHit}`,
    );
  }
  const direct = findDirectTests(changedFiles, new Set(allFiles));
  const closure = collectTransitiveClosure(
    changedFiles,
    buildReverseAdj(edges),
    options.maxDepth ?? 4,
  );
  const transitive = [...closure]
    .filter((f) => isTestFilePath(f) && !direct.has(f))
    .sort(byCodeUnit);
  return finalizeTestSelection(
    [...direct].sort(byCodeUnit),
    transitive,
    [...closure].sort(byCodeUnit),
    allTests,
    options.maxBlastRatio ?? 0.35,
  );
}
