/** How the oversight board comes to a verdict (F1). */
import type { OversightConfig, OversightMember, OversightVerdict } from "./oversight";

export interface OversightVote {
  readonly member: string;
  readonly approve: boolean;
  /** Why, in a sentence or two. */
  readonly reason: string;
}

export interface Tally {
  readonly verdict: OversightVerdict;
  /** What share of the weight that voted is for the change, from 0 to 1. */
  readonly approval: number;
}

/**
 * Members vote by weight. With fewer votes than the quorum nothing is decided yet (`pending`). The
 * change is approved or rejected when that side has the needed share of the weight that voted;
 * when neither has it, the board is split (`deadlock`).
 */
export function tally(
  members: readonly OversightMember[],
  votes: readonly OversightVote[],
  { quorum, approval_threshold: needed }: OversightConfig,
): Tally {
  const weightOf = (cast: readonly OversightVote[]) =>
    cast.reduce((sum, v) => sum + (members.find((m) => m.id === v.member)?.weight ?? 0), 0);
  const all = weightOf(votes);
  const approval = all > 0 ? weightOf(votes.filter((v) => v.approve)) / all : 0;
  if (votes.length < quorum || all === 0) return { verdict: "pending", approval };
  if (approval >= needed) return { verdict: "approved", approval };
  return { verdict: 1 - approval >= needed ? "rejected" : "deadlock", approval };
}
