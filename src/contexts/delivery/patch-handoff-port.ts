import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** The build loop runs in a disposable clone, and its work crosses only as a judged patch (ADR-0011). */
export interface PatchHandoffPort {
  prepare(trustedRepo: string, baseSha: string): Promise<Result<string, AdapterError>>;
  exportAndApply(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    commitMessage: string,
  ): Promise<Result<{ readonly applied: boolean; readonly sha?: string }, AdapterError>>;
  /**
   * A new clone at `head` with the work of `agentDir`, which was made on `baseSha`. Fails when it does
   * not fit there. So a patch still only lands on the commit it is for (ADR-0072).
   */
  carryOver(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    head: string,
  ): Promise<Result<string, AdapterError>>;
  /** Lets tests run in the clone: copies the trusted repo's installed packages into it, if any. A
   * link would lead out of the agent's sandbox, and let agent code change the trusted copy. */
  linkDependencies?(trustedRepo: string, agentDir: string): Promise<void>;
  cleanup(agentDir: string): Promise<void>;
}
