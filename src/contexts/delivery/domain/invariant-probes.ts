/**
 * Shipwright v13.0 Pillar 4b (ADR-0038): Dynamic Semantic Invariant Probes (`invariant_probes`).
 *
 * Pure F1 zero-dependency token/AST semantic scanner (using `debruijn-ast-lexer`):
 * Catches preexisting no-diff baseline defects (empty catch blocks, fail-open `|| true`,
 * unbounded `while (true)` loops without break/return/throw, and `@ts-ignore`/`@ts-nocheck`).
 */
import { lexTypeScript, type TsTok } from "./debruijn-ast-lexer";

export interface InvariantProbeFinding {
  readonly probeId:
    | "no-empty-catch"
    | "no-fail-open-or-true"
    | "no-unbounded-while-true"
    | "no-ts-ignore-bypass";
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

export interface InvariantProbeReport {
  readonly schema: "invariant-probes-1";
  readonly passed: boolean;
  readonly filesScanned: number;
  readonly probesRun: number;
  readonly findings: readonly InvariantProbeFinding[];
}

function findMatchingBrace(toks: readonly TsTok[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < toks.length; i++) {
    if (toks[i]?.val === "{") depth += 1;
    else if (toks[i]?.val === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return toks.length - 1;
}

function checkUnboundedWhile(
  file: string,
  toks: readonly TsTok[],
  i: number,
  findings: InvariantProbeFinding[],
): void {
  if (
    toks[i]?.val !== "while" ||
    toks[i + 1]?.val !== "(" ||
    toks[i + 2]?.val !== "true" ||
    toks[i + 3]?.val !== ")" ||
    toks[i + 4]?.val !== "{"
  ) {
    return;
  }
  const body = toks.slice(i + 5, findMatchingBrace(toks, i + 4));
  if (
    !body.some(
      (b) => b.kind === "id" && (b.val === "break" || b.val === "return" || b.val === "throw"),
    )
  ) {
    findings.push({
      probeId: "no-unbounded-while-true",
      file,
      line: toks[i]?.line ?? 1,
      detail: "Unbounded `while (true)` loop lacks any break/return/throw statement.",
    });
  }
}

function scanTokenProbes(
  file: string,
  toks: readonly TsTok[],
  findings: InvariantProbeFinding[],
): void {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!t) break;
    if (t.kind === "id" && t.val === "catch") {
      let j = i + 1;
      if (toks[j]?.val === "(") {
        while (j < toks.length && toks[j]?.val !== ")") j += 1;
        j += 1;
      }
      if (toks[j]?.val === "{" && toks[j + 1]?.val === "}") {
        findings.push({
          probeId: "no-empty-catch",
          file,
          line: t.line,
          detail: "Empty catch block silently swallows runtime exceptions.",
        });
      }
    }
    if (t.kind === "op" && t.val === "||" && toks[i + 1]?.val === "true") {
      findings.push({
        probeId: "no-fail-open-or-true",
        file,
        line: t.line,
        detail: "Fail-open `|| true` predicate unconditionally bypasses guard.",
      });
    }
    if (t.kind === "id" && t.val === "while") checkUnboundedWhile(file, toks, i, findings);
  }
}

function scanSourceFile(file: string, content: string, findings: InvariantProbeFinding[]): void {
  for (const [idx, rawLine] of content.split(/\r?\n/).entries()) {
    if (/@ts-ignore\b|@ts-nocheck\b/.test(rawLine)) {
      findings.push({
        probeId: "no-ts-ignore-bypass",
        file,
        line: idx + 1,
        detail: "Type-safety bypass directive (@ts-ignore / @ts-nocheck) detected.",
      });
    }
  }
  scanTokenProbes(file, lexTypeScript(content), findings);
}

/** Runs all 4 semantic AST invariant probes over a set of TypeScript source files. */
export function evaluateInvariantProbes(
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): InvariantProbeReport {
  const findings: InvariantProbeFinding[] = [];
  for (const f of files) {
    scanSourceFile(f.path, f.content, findings);
  }
  return {
    schema: "invariant-probes-1",
    passed: findings.length === 0 && files.length > 0,
    filesScanned: files.length,
    probesRun: files.length * 4,
    findings,
  };
}
