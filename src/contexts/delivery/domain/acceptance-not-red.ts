/**
 * The stop when no acceptance test could be proven red (ADR-0015): its first line names the cause,
 * its last line what a person can do. The detail is one line per failed attempt
 * (`attempt 2: writer failed or timed out`), then the last proof's output; either may be missing.
 */

export const NOT_RED = "no acceptance test could be proven red for the right reason";

const MAX_CAUSE = 200;

/** Why the last attempt failed, from the detail; a plain note when nothing was recorded. */
export function notRedCause(detail: string): string {
  const lines = detail
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const attempts = lines.filter((l) => /^attempt \d+: /.test(l));
  const cause =
    attempts.at(-1)?.replace(/^attempt \d+: /, "") ??
    lines.find((l) => l.startsWith("✗"))?.replace(/^✗\s*/, "") ??
    lines[0] ??
    "no attempt recorded why";
  return cause.length > MAX_CAUSE ? `${cause.slice(0, MAX_CAUSE - 1)}…` : cause;
}

const REWRITE = "rewrite the issue's acceptance criteria so a test can check each one";

/** What a person can do next; in `warn` the run goes on, so only the criteria are left to fix. */
export function notRedStep(mode: "enforce" | "warn"): string {
  if (mode === "warn") return `What to do: to lock tests next time, ${REWRITE}, then run again.`;
  return `What to do: run the build again, rerun with --acceptance warn to build without locked tests, or ${REWRITE}.`;
}

/** The whole message: the cause on the first line, the detail, then the step. */
export function notRedMessage(detail: string, mode: "enforce" | "warn"): string {
  const cause = notRedCause(detail);
  const body = detail.trim() === cause ? "" : detail.trim();
  return [`${NOT_RED}: ${cause}`, body, notRedStep(mode)].filter(Boolean).join("\n");
}
