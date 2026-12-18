/** Port interface for `shipwright checks` (GitHub Checks API). */
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { CheckRunSummary, RepoSlug } from "./domain/checks";

export interface ChecksPort {
  readonly isNoGithub: () => boolean;
  readonly nowIso: () => string;
  readonly detectRepo: () => Promise<RepoSlug | null>;
  readonly checkAvailable: (owner: string, repo: string) => Promise<boolean>;
  readonly createCheckRun: (
    owner: string,
    repo: string,
    payload: Record<string, unknown>,
    idempotencyHint: string,
  ) => Promise<Result<string, AdapterError>>;
  readonly updateCheckRun: (
    owner: string,
    repo: string,
    runId: string,
    payload: Record<string, unknown>,
    idempotencyHint: string,
  ) => Promise<Result<void, AdapterError>>;
  readonly listCheckRuns: (
    owner: string,
    repo: string,
    headSha: string,
  ) => Promise<Result<readonly CheckRunSummary[], AdapterError>>;
  readonly saveStageRunIds: (mapping: Readonly<Record<string, string>>) => Promise<void>;
  readonly loadStageRunIds: () => Promise<Record<string, string>>;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
