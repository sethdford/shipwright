import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

export interface PipelineDeployRequest {
  readonly repoRoot: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly prUrl: string;
  readonly issueNumber: string;
  readonly environment: string;
}

export interface PipelineDeployResult {
  readonly deployed: boolean;
  readonly environment: string;
  readonly deploymentUrl?: string;
  readonly summary: string;
}

export interface PipelineDeployPort {
  deploy(req: PipelineDeployRequest): Promise<Result<PipelineDeployResult, AdapterError>>;
}
