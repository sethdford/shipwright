import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { PatchFile } from "./domain/test-gaps";

export type { PatchFile };

/** The build loop runs in a disposable clone, and its work crosses only as a judged patch (ADR-0011). */
export interface PatchLanding {
  readonly applied: boolean;
  readonly sha?: string;
  /** Decision records that the agent changed and that did not land: a person writes those (ADR-0094). */
  readonly leftOut?: readonly string[];
}

export interface PatchHandoffPort {
  /** The paths that no patch of an agent may change, as globs. */
  protectedPaths?(): Promise<readonly string[]>;
  prepare(trustedRepo: string, baseSha: string): Promise<Result<string, AdapterError>>;
  /** `refuse` may say why a patch that the judge accepts still must not land. It can't let more in. */
  exportAndApply(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    commitMessage: string,
    refuse?: (files: readonly PatchFile[], patch: string) => string | null,
  ): Promise<Result<PatchLanding, AdapterError>>;
  /**
   * A new clone at `head` with the work of `agentDir`, which was made on `baseSha`. Fails when it does
   * not fit there. So a patch still only lands on the commit it is for (ADR-0073).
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
