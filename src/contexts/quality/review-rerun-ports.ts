/** Ports for `shipwright review-rerun` (F2 — application depends on ports only). */
import type { ReviewCheckRun } from "./domain/review-rerun";

export type { ReviewCheckRun };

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
