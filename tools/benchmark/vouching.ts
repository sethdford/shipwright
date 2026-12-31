/** What Shipwright's own word on a change is worth: how often it is right, and how often it is given. */
import type { Trial } from "./trials";

export interface Vouching {
  /** Changes that it vouched for, and how many of them the hidden tests accept. */
  readonly vouched: number;
  readonly right: number;
  /** Changes that the hidden tests accept, vouched for or not. */
  readonly solved: number;
  readonly judged: number;
}

export function vouchingOf(trials: readonly Trial[]): Vouching {
  const judged = trials.filter((t) => t.outcome !== "invalid" && t.vouched !== null);
  const vouched = judged.filter((t) => t.vouched);
  const solved = (of: readonly Trial[]) => of.filter((t) => t.outcome === "solved").length;
  return {
    ...{ vouched: vouched.length, right: solved(vouched) },
    ...{ solved: solved(judged), judged: judged.length },
  };
}

export function renderVouching(trials: readonly Trial[]): string {
  const { vouched, right, solved, judged } = vouchingOf(trials);
  return (
    `It vouched for ${vouched} of ${judged} changes, and the hidden tests accept ${right} of those. ` +
    `Of the ${solved} right changes it vouched for ${right}.`
  );
}
