import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

export interface PipelineProofSummary {
  readonly status: "pass" | "fail" | "skipped";
  readonly blocked: boolean;
  readonly section: string;
  readonly failures: readonly string[];
}

export interface PipelineProofPort {
  runAppProof(
    repoRoot: string,
    baseRef: string,
    label: string,
  ): Promise<Result<PipelineProofSummary, AdapterError>>;
}
