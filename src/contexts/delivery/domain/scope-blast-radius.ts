/**
 * Pure F1 Scoped Blast-Radius Guard (#8993).
 *
 * Fails closed when a patch modifies paths outside a task's declared scope globs,
 * touches protected trust-boundary paths, or exceeds declared file or changed-line budgets.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import { err, ok, type Result } from "../../../shared/kernel/result";

export interface TaskScopeBudget {
  readonly allowedPathGlobs: readonly string[];
  readonly maxFiles: number;
  readonly maxChangedLines: number;
  readonly protectedPrefixes?: readonly string[];
}

export type ScopeBlastViolationKind =
  "out_of_scope_path" | "protected_path" | "file_budget_exceeded" | "line_budget_exceeded";

export interface ScopeBlastViolation {
  readonly kind: ScopeBlastViolationKind;
  readonly detail: string;
}

export interface ScopedBlastRadiusPass {
  readonly filesChanged: readonly string[];
  readonly changedLines: number;
}

const DEFAULT_PROTECTED_PREFIXES = [
  ".github/workflows/",
  ".github/actions/",
  ".claude/hooks/",
  "tools/arch/",
] as const;

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped
    .replace(/\*\*\//g, "(?:.+/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${pattern}$`);
}

function matchesAnyGlob(path: string, globs: readonly string[]): boolean {
  if (globs.length === 0) return true;
  return globs.some((g) => globToRegExp(g).test(path));
}

function parseDiffStats(diffText: string): { files: string[]; changedLines: number } {
  const files = new Set<string>();
  let changedLines = 0;
  for (const line of diffText.split("\n")) {
    const hdr = /^(?:\+\+\+\s+b\/|diff --git a\/.+ b\/)(.+)$/.exec(line);
    if (hdr?.[1] && hdr[1] !== "/dev/null") {
      files.add(hdr[1]);
      continue;
    }
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      changedLines += 1;
    }
  }
  return { files: [...files].sort(byCodeUnit), changedLines };
}

/** Evaluates a unified diff against a task's declared path globs and file/line budgets. */
export function evaluateScopedBlastRadius(
  diffText: string,
  scope: TaskScopeBudget,
): Result<ScopedBlastRadiusPass, readonly ScopeBlastViolation[]> {
  const { files, changedLines } = parseDiffStats(diffText);
  const protectedPrefixes = scope.protectedPrefixes ?? DEFAULT_PROTECTED_PREFIXES;
  const violations: ScopeBlastViolation[] = [];
  for (const file of files) {
    if (protectedPrefixes.some((p) => file === p || file.startsWith(p))) {
      violations.push({
        kind: "protected_path",
        detail: `Protected trust-boundary path modified: ${file}`,
      });
    } else if (!matchesAnyGlob(file, scope.allowedPathGlobs)) {
      violations.push({
        kind: "out_of_scope_path",
        detail: `Path outside declared task scope (${scope.allowedPathGlobs.join(", ")}): ${file}`,
      });
    }
  }
  if (files.length > scope.maxFiles) {
    violations.push({
      kind: "file_budget_exceeded",
      detail: `Changed ${files.length} file(s), exceeding task budget of ${scope.maxFiles}`,
    });
  }
  if (changedLines > scope.maxChangedLines) {
    violations.push({
      kind: "line_budget_exceeded",
      detail: `Changed ${changedLines} line(s), exceeding task budget of ${scope.maxChangedLines}`,
    });
  }
  if (violations.length > 0) return err(violations);
  return ok({ filesChanged: files, changedLines });
}
