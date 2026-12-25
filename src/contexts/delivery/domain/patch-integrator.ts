/**
 * Pure F1 ADR-0011 multi-worker patch integrator.
 * Parses unified diffs produced by parallel workers, checks strict path ownership and locked
 * holdout boundaries, and detects same-file / overlapping-hunk conflicts fail-closed.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import { detectSemanticMergeConflicts, type SemanticMergeConflict } from "./semantic-merge";
import { pathsOverlap } from "./task-dag";

export interface WorkerPatch {
  readonly nodeId: string;
  readonly ownedPaths: readonly string[];
  readonly readOnly?: boolean;
  readonly diff: string;
}

export interface HunkRange {
  readonly startLine: number;
  readonly endLine: number;
}

export interface ParsedFileDiff {
  readonly path: string;
  readonly hunks: readonly HunkRange[];
}

export interface PatchConflict {
  readonly path: string;
  readonly firstNodeId: string;
  readonly secondNodeId: string;
  readonly reason: "overlapping_hunk" | "same_file_collision";
}

export interface PathEscape {
  readonly nodeId: string;
  readonly path: string;
  readonly reason: "outside_owned_paths" | "read_only_worker_modified_file" | "holdout_tampered";
}

export interface PatchIntegrationReport {
  readonly clean: boolean;
  readonly orderedPatches: readonly WorkerPatch[];
  readonly mergedFiles: readonly string[];
  readonly conflicts: readonly PatchConflict[];
  readonly semanticConflicts: readonly SemanticMergeConflict[];
  readonly escapes: readonly PathEscape[];
}

const DIFF_FILE_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parses unified diff file sections and old-file hunk line ranges. */
export function parseUnifiedDiffFiles(diff: string): readonly ParsedFileDiff[] {
  const files: ParsedFileDiff[] = [];
  let currentPath: string | null = null;
  let currentHunks: HunkRange[] = [];

  const flush = () => {
    if (currentPath !== null) {
      files.push({ path: currentPath, hunks: currentHunks });
    }
  };

  for (const line of diff.split("\n")) {
    const fileMatch = DIFF_FILE_RE.exec(line);
    if (fileMatch) {
      flush();
      currentPath = (fileMatch[2] ?? fileMatch[1] ?? "").trim();
      currentHunks = [];
      continue;
    }
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch && currentPath !== null) {
      const start = Number.parseInt(hunkMatch[1] ?? "1", 10);
      const count = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      currentHunks.push({ startLine: start, endLine: start + Math.max(0, count - 1) });
    }
  }
  flush();
  return files;
}

function hunksOverlap(a: readonly HunkRange[], b: readonly HunkRange[]): boolean {
  for (const ha of a) {
    for (const hb of b) {
      if (ha.startLine <= hb.endLine && hb.startLine <= ha.endLine) return true;
    }
  }
  return false;
}

function isOwnedPath(filePath: string, ownedPaths: readonly string[]): boolean {
  if (ownedPaths.length === 0) return true;
  return ownedPaths.some((prefix) => pathsOverlap(filePath, prefix));
}

function isLockedPath(filePath: string, lockedPaths: readonly string[]): boolean {
  return lockedPaths.some((locked) => pathsOverlap(filePath, locked));
}

function checkPathEscape(
  patch: WorkerPatch,
  filePath: string,
  strict: boolean,
  locked: readonly string[],
): PathEscape | null {
  if (isLockedPath(filePath, locked)) {
    return { nodeId: patch.nodeId, path: filePath, reason: "holdout_tampered" };
  }
  if (patch.readOnly) {
    return { nodeId: patch.nodeId, path: filePath, reason: "read_only_worker_modified_file" };
  }
  if (strict && patch.ownedPaths.length > 0 && !isOwnedPath(filePath, patch.ownedPaths)) {
    return { nodeId: patch.nodeId, path: filePath, reason: "outside_owned_paths" };
  }
  return null;
}

function recordFileConflicts(
  seenByFile: Map<string, { nodeId: string; hunks: readonly HunkRange[] }[]>,
  file: ParsedFileDiff,
  nodeId: string,
  conflicts: PatchConflict[],
): void {
  const prevList = seenByFile.get(file.path) ?? [];
  for (const prev of prevList) {
    conflicts.push({
      path: file.path,
      firstNodeId: prev.nodeId,
      secondNodeId: nodeId,
      reason: hunksOverlap(prev.hunks, file.hunks) ? "overlapping_hunk" : "same_file_collision",
    });
  }
  prevList.push({ nodeId, hunks: file.hunks });
  seenByFile.set(file.path, prevList);
}

/**
 * Validates and orders parallel worker patches before applying to the trusted checkout.
 * Fails closed (`clean: false`) on textual conflicts, cross-worker semantic contract conflicts,
 * ownership escapes, or locked holdout edits.
 */
export function integrateWorkerPatches(
  patches: readonly WorkerPatch[],
  options: {
    readonly strictOwnership?: boolean;
    readonly lockedHoldoutPaths?: readonly string[];
  } = {},
): PatchIntegrationReport {
  const strict = options.strictOwnership ?? true;
  const locked = options.lockedHoldoutPaths ?? [];
  const conflicts: PatchConflict[] = [];
  const escapes: PathEscape[] = [];
  const seenByFile = new Map<string, { nodeId: string; hunks: readonly HunkRange[] }[]>();
  const ordered = [...patches].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const mergedFileSet = new Set<string>();

  for (const patch of ordered) {
    for (const file of parseUnifiedDiffFiles(patch.diff)) {
      mergedFileSet.add(file.path);
      const violation = checkPathEscape(patch, file.path, strict, locked);
      if (violation) escapes.push(violation);
      recordFileConflicts(seenByFile, file, patch.nodeId, conflicts);
    }
  }
  const semanticConflicts = detectSemanticMergeConflicts(ordered);

  return {
    clean: conflicts.length === 0 && escapes.length === 0 && semanticConflicts.length === 0,
    orderedPatches: ordered.filter((p) => p.diff.trim().length > 0),
    mergedFiles: [...mergedFileSet].sort(byCodeUnit),
    conflicts,
    semanticConflicts,
    escapes,
  };
}

/**
 * The workers whose patches must not land as they are, each with the reason. Two changes to different
 * places of one file may both land: git places them, and the tests of the whole change judge them.
 */
export function setAside(report: PatchIntegrationReport): ReadonlyMap<string, string> {
  const why = new Map<string, string>();
  for (const e of report.escapes) {
    why.set(e.nodeId, `its patch changes ${e.path} (${e.reason.replaceAll("_", " ")})`);
  }
  for (const c of report.conflicts) {
    if (c.reason === "same_file_collision" || why.has(c.firstNodeId)) continue;
    why.set(
      c.secondNodeId,
      `its patch and the one of ${c.firstNodeId} both change the same lines of ${c.path}`,
    );
  }
  for (const c of report.semanticConflicts) {
    if (!why.has(c.producerWorker)) why.set(c.consumerWorker, c.evidence);
  }
  return why;
}
