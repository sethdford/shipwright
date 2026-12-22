/**
 * Shipwright v13.0 Pillar 4b (ADR-0038): Dynamic Semantic Invariant Probes (`invariant_probes`).
 *
 * Red-team hardened (C6, H11): comment-only `@ts-ignore`, balanced `catch`, `{ ; }` empty catches,
 * `|| (true)` / `true ||` / `|| !false` / `||= true` / `?? true`, nested-closure loop checks,
 * braceless `while (true)` and `for (;;)`.
 */
import { lexTypeScriptWithComments, type TsTok } from "./debruijn-ast-lexer";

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

function findMatching(
  toks: readonly TsTok[],
  openIdx: number,
  openCh: string,
  closeCh: string,
): number {
  let depth = 0;
  for (let i = openIdx; i < toks.length; i++) {
    if (toks[i]?.val === openCh) depth += 1;
    else if (toks[i]?.val === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return toks.length - 1;
}

const LOOP_EXITS = ["break", "return", "throw"];

/** Where the function that starts at `start` ends: after its braces, or at its semicolon. */
function endOfFunction(body: readonly TsTok[], start: number): number {
  const brace = body.findIndex((t, at) => at > start && t.val === "{");
  if (brace >= 0) return findMatching(body, brace, "{", "}") + 1;
  const semicolon = body.findIndex((t, at) => at > start && t.val === ";");
  return semicolon < 0 ? body.length : semicolon + 1;
}

/** Whether the loop can leave by itself. What a function inside it does is not counted. */
function hasDirectLoopExit(body: readonly TsTok[]): boolean {
  let skipTo = 0;
  for (const [i, t] of body.entries()) {
    if (i < skipTo) continue;
    if (t.val === "function" || t.val === "=>") skipTo = endOfFunction(body, i);
    else if (t.kind === "id" && LOOP_EXITS.includes(t.val) && body[i - 1]?.val !== ".") return true;
  }
  return false;
}

function isTruthLiteralAt(toks: readonly TsTok[], idx: number): boolean {
  let i = idx;
  while (toks[i]?.val === "(") i += 1;
  if (toks[i]?.val === "true") return true;
  return toks[i]?.val === "!" && toks[i + 1]?.val === "false";
}

function checkCatchProbe(
  file: string,
  toks: readonly TsTok[],
  i: number,
  findings: InvariantProbeFinding[],
): void {
  let j = i + 1;
  if (toks[j]?.val === "(") j = findMatching(toks, j, "(", ")") + 1;
  if (toks[j]?.val !== "{") return;
  const end = findMatching(toks, j, "{", "}");
  const inner = toks
    .slice(j + 1, end)
    .filter((x) => x.val !== ";" && x.val !== "{" && x.val !== "}");
  if (inner.length === 0) {
    findings.push({
      probeId: "no-empty-catch",
      file,
      line: toks[i]?.line ?? 1,
      detail: "Empty catch block silently swallows runtime exceptions.",
    });
  }
}

function infiniteLoopBodyStart(toks: readonly TsTok[], i: number): number {
  const t = toks[i];
  if (!t) return -1;
  if (t.val === "while" && toks[i + 1]?.val === "(") {
    const close = findMatching(toks, i + 1, "(", ")");
    const cond = toks.slice(i + 2, close);
    return cond.length === 1 && (cond[0]?.val === "true" || cond[0]?.val === "1") ? close + 1 : -1;
  }
  if (
    t.val === "for" &&
    toks[i + 1]?.val === "(" &&
    toks[i + 2]?.val === ";" &&
    toks[i + 3]?.val === ";" &&
    toks[i + 4]?.val === ")"
  ) {
    return i + 5;
  }
  return -1;
}

function checkLoopProbe(
  file: string,
  toks: readonly TsTok[],
  i: number,
  findings: InvariantProbeFinding[],
): void {
  const bodyStart = infiniteLoopBodyStart(toks, i);
  if (bodyStart < 0) return;
  const semi = toks.findIndex((x, idx) => idx >= bodyStart && x.val === ";");
  const body =
    toks[bodyStart]?.val === "{"
      ? toks.slice(bodyStart + 1, findMatching(toks, bodyStart, "{", "}"))
      : toks.slice(bodyStart, Math.max(bodyStart + 1, semi + 1));
  if (!hasDirectLoopExit(body)) {
    findings.push({
      probeId: "no-unbounded-while-true",
      file,
      line: toks[i]?.line ?? 1,
      detail: "Unbounded infinite loop lacks any direct break/return/throw statement.",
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
    if (t.kind === "id" && t.val === "catch") checkCatchProbe(file, toks, i, findings);
    if (
      t.kind === "op" &&
      (t.val === "||" || t.val === "||=" || t.val === "??") &&
      isTruthLiteralAt(toks, i + 1)
    ) {
      findings.push({
        probeId: "no-fail-open-or-true",
        file,
        line: t.line,
        detail: `Fail-open \`${t.val} true\` predicate unconditionally bypasses guard.`,
      });
    } else if (t.kind === "id" && t.val === "true" && toks[i + 1]?.val === "||") {
      findings.push({
        probeId: "no-fail-open-or-true",
        file,
        line: t.line,
        detail: "Fail-open `true || ...` predicate unconditionally bypasses guard.",
      });
    }
    if (t.kind === "id" && (t.val === "while" || t.val === "for"))
      checkLoopProbe(file, toks, i, findings);
  }
}

function scanSourceFile(file: string, content: string, findings: InvariantProbeFinding[]): void {
  const { tokens, comments } = lexTypeScriptWithComments(content);
  for (const c of comments) {
    if (/@ts-ignore\b|@ts-nocheck\b/.test(c.text)) {
      findings.push({
        probeId: "no-ts-ignore-bypass",
        file,
        line: c.line,
        detail: "Type-safety bypass directive (@ts-ignore / @ts-nocheck) detected in comment.",
      });
    }
  }
  scanTokenProbes(file, tokens, findings);
}

/** Runs all 4 semantic AST invariant probes over a set of TypeScript source files. */
export function evaluateInvariantProbes(
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): InvariantProbeReport {
  const findings: InvariantProbeFinding[] = [];
  for (const f of files) scanSourceFile(f.path, f.content, findings);
  return {
    schema: "invariant-probes-1",
    passed: findings.length === 0 && files.length > 0,
    filesScanned: files.length,
    probesRun: files.length * 4,
    findings,
  };
}
