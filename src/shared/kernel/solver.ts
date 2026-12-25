import type { WorkspaceStore } from "./ports";

type SolverRun = Awaited<ReturnType<WorkspaceStore["run"]>>;

/** Asks Z3 about an SMT-LIB2 text. Without Z3 on the machine the exit code is 127. */
export function runZ3(
  ws: Pick<WorkspaceStore, "run">,
  smt2: string,
  timeoutMs = 15_000,
): Promise<SolverRun> {
  return ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
}

/**
 * Z3's answer. Only the first line counts: Z3 also goes on after an error or an unsupported
 * command, but then it answers about another problem, and that proves nothing.
 */
export function solverAnswer(stdout: string): "sat" | "unsat" | "unknown" {
  const first = stdout.trim().split("\n")[0]?.trim();
  return first === "sat" || first === "unsat" ? first : "unknown";
}

/** All of these SMT-LIB terms at once. No terms at all is true. */
export function allOf(terms: readonly string[]): string {
  if (terms.length > 1) return `(and ${terms.join(" ")})`;
  return terms[0] ?? "true";
}

/** True when Z3 proves that nothing satisfies the text. */
export const provesUnsat = async (
  ws: Pick<WorkspaceStore, "run">,
  smt2: string,
): Promise<boolean> => solverAnswer((await runZ3(ws, smt2)).stdout) === "unsat";
