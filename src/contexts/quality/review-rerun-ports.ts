/** Ports for `shipwright review-rerun` (F2 — application depends on ports only). */

export interface ReviewCheckRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export interface ReviewRerunPort {
  readPolicyRerunMarker(): Promise<string>;
  readPolicyTimeoutMinutes(fallback: number): Promise<number>;
  listPrCommentBodies(prNumber: string): Promise<readonly string[]>;
  getPrHeadSha(prNumber: string): Promise<string | null>;
  postPrComment(prNumber: string, headSha: string, body: string): Promise<boolean>;
  getRepoNameWithOwner(): Promise<string | null>;
  listReviewCheckRuns(ownerRepo: string, headSha: string): Promise<readonly ReviewCheckRun[]>;
  recordRerunEvent(prNumber: string, shortSha: string, reviewAgent: string): Promise<void>;
  nowEpochSec(): number;
  sleepMs(ms: number): Promise<void>;
}
