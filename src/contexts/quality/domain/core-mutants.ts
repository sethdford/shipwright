/** Small wrong versions of the verified core. A theorem set that accepts one of them proves too little. */

import { toLean } from "./core-emit";
import type { BinOp, CoreExpr, CoreFunction } from "./core-parser";

export interface CoreMutant {
  readonly label: string;
  readonly functions: readonly CoreFunction[];
}

const SWAPS: Partial<Record<BinOp, BinOp>> = {
  "&&": "||",
  "||": "&&",
  "===": "!==",
  "!==": "===",
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
  "+": "-",
  "-": "+",
};

function mutateHere(e: CoreExpr): readonly CoreExpr[] {
  if (e.k === "int") return [{ ...e, value: e.value + 1 }];
  if (e.k === "not") return [e.a];
  if (e.k === "if") return [{ ...e, a: e.b, b: e.a }];
  if (e.k !== "bin") return [];
  const swap = SWAPS[e.op];
  const out: CoreExpr[] = swap ? [{ ...e, op: swap }] : [];
  if (e.op === "&&" || e.op === "||") out.push(e.a, e.b);
  return out;
}

function mutateInside(e: CoreExpr): readonly CoreExpr[] {
  if (e.k === "not") return mutants(e.a).map((a) => ({ ...e, a }));
  if (e.k === "bin") {
    return [...mutants(e.a).map((a) => ({ ...e, a })), ...mutants(e.b).map((b) => ({ ...e, b }))];
  }
  if (e.k === "if") {
    return [
      ...mutants(e.c).map((c) => ({ ...e, c })),
      ...mutants(e.a).map((a) => ({ ...e, a })),
      ...mutants(e.b).map((b) => ({ ...e, b })),
    ];
  }
  if (e.k !== "call") return [];
  return e.args.flatMap((arg, i) =>
    mutants(arg).map((m) => ({ ...e, args: e.args.map((x, j) => (j === i ? m : x)) })),
  );
}

function mutants(e: CoreExpr): readonly CoreExpr[] {
  return [...mutateHere(e), ...mutateInside(e)];
}

export function coreMutants(functions: readonly CoreFunction[]): readonly CoreMutant[] {
  return functions.flatMap((fn) =>
    mutants(fn.body).map((body) => ({
      label: `${fn.name} := ${toLean(body)}`,
      functions: functions.map((f) => (f === fn ? { ...fn, body } : f)),
    })),
  );
}
