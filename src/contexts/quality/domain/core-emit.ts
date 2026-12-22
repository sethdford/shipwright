/** Writes the parsed verified core as Lean 4 definitions and as SMT-LIB functions (ADR-0046). */
import {
  type BinOp,
  type CoreExpr,
  type CoreFunction,
  type CoreType,
  parseVerifiedCore,
} from "./core-parser";

export const VERIFIED_CORE_PATH = "src/shared/kernel/verified-core.ts";
export const LEAN_CORE_PATH = "lean/ShipwrightKernel/Core.lean";
export const SMT_CORE_PATH = "src/shared/kernel/verified-core-smt.generated.ts";

const LEAN_TYPE: Record<CoreType, string> = { number: "Int", boolean: "Bool" };
const SMT_TYPE: Record<CoreType, string> = { number: "Int", boolean: "Bool" };

function leanBin(op: BinOp, a: string, b: string): string {
  if (op === "===") return `(${a} == ${b})`;
  if (op === "!==") return `(${a} != ${b})`;
  if (op === "&&" || op === "||" || op === "+" || op === "-") return `(${a} ${op} ${b})`;
  return `(decide (${a} ${op} ${b}))`;
}

export function toLean(e: CoreExpr): string {
  if (e.k === "int" || e.k === "bool") return String(e.value);
  if (e.k === "ref") return e.name;
  if (e.k === "not") return `(!${toLean(e.a)})`;
  if (e.k === "bin") return leanBin(e.op, toLean(e.a), toLean(e.b));
  if (e.k === "if") return `(if ${toLean(e.c)} then ${toLean(e.a)} else ${toLean(e.b)})`;
  return `(${[e.name, ...e.args.map(toLean)].join(" ")})`;
}

function opFor(e: {
  readonly k: "bin";
  readonly op: BinOp;
  readonly a: CoreExpr;
  readonly b: CoreExpr;
}) {
  if (e.op === "===") return "=";
  if (e.op === "&&") return "and";
  if (e.op === "||") return "or";
  return e.op;
}

function toSmt(e: CoreExpr): string {
  if (e.k === "int" || e.k === "bool") return String(e.value);
  if (e.k === "ref") return e.name;
  if (e.k === "not") return `(not ${toSmt(e.a)})`;
  if (e.k === "if") return `(ite ${toSmt(e.c)} ${toSmt(e.a)} ${toSmt(e.b)})`;
  if (e.k === "call") return `(${[e.name, ...e.args.map(toSmt)].join(" ")})`;
  const [a, b] = [toSmt(e.a), toSmt(e.b)];
  if (e.op === "!==") return `(not (= ${a} ${b}))`;
  const op = opFor(e);
  return `(${op} ${a} ${b})`;
}

function leanDef(fn: CoreFunction): string {
  const params = fn.params.map((p) => `(${p.name} : ${LEAN_TYPE[p.type]})`).join(" ");
  return `def ${fn.name} ${params} : ${LEAN_TYPE[fn.returns]} :=\n  ${toLean(fn.body)}`;
}

function smtDef(fn: CoreFunction): string {
  const params = fn.params.map((p) => `(${p.name} ${SMT_TYPE[p.type]})`).join(" ");
  return `(define-fun ${fn.name} (${params}) ${SMT_TYPE[fn.returns]} ${toSmt(fn.body)})`;
}

const NOTICE = `Generated from ${VERIFIED_CORE_PATH} by \`bun run proofs:gen\`. Do not edit.`;

export function leanModule(functions: readonly CoreFunction[]): string {
  const parts = [`/- ${NOTICE} -/`, "namespace ShipwrightKernel.Core", ...functions.map(leanDef)];
  return `${[...parts, "end ShipwrightKernel.Core"].join("\n\n")}\n`;
}

export function emitLeanCore(source: string): string {
  return leanModule(parseVerifiedCore(source));
}

export function emitSmtCore(source: string): string {
  // Same line breaks as Biome, so that formatting never makes the file look stale.
  const entries = parseVerifiedCore(source).map((fn) => {
    const [key, value] = [`  ${fn.name}:`, `"${smtDef(fn)}",`];
    return key.length + 1 + value.length <= 100 ? `${key} ${value}` : `${key}\n    ${value}`;
  });
  return [
    `/** ${NOTICE} */`,
    "export const VERIFIED_CORE_SMT = {",
    ...entries,
    "} as const;",
    "",
  ].join("\n");
}
