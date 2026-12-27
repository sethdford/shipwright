import type { ChangeSignals } from "./change-features";

/**
 * The verifier's score log, joined to outcomes. Pure.
 *
 * History has no execution signals: a closed PR does not say whether its tests passed in the run,
 * what the rubric gave it or what the critic thought. So `verify score` records them, keyed by the
 * branch the PR is opened from, and training reads them back for each labelled PR. Without this
 * the critic's weight could never move off its prior, because every historical example had a
 * critic feature of 0.
 */
export interface ScoreRecord {
  readonly atMs: number;
  readonly branch: string;
  readonly headSha: string;
  readonly probability: number;
  readonly signals: ChangeSignals;
}
