/** What a `shipwright memory` subcommand prints, and how it ends. */
export interface MemoryRunOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}
