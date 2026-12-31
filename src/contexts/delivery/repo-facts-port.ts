/** What Shipwright proved about a repository, as the pipeline uses it (ADR-0100). */
export interface ProvenFacts {
  /** A test command that ran here, or "" when none is known. */
  readonly testCmd: string;
  /** What an agent is told: the commands that work, and the tests that fail without any change. */
  readonly note: string;
}

export interface RepoFactsPort {
  /** The facts that still hold on the base branch; null when nothing is known. Never fails a run. */
  proven(repoRoot: string, baseBranch: string): Promise<ProvenFacts | null>;
  /** The rules of the base branch that the branch's change breaks, one text each (ADR-0101). */
  brokenRules?(repoRoot: string, baseBranch: string): Promise<readonly string[]>;
}
