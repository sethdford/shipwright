/** The ways to attack the ship, in the order the page lists them. */
export const ATTACKS = ["ball", "torpedo", "lightning", "breaker"] as const;
export type Attack = (typeof ATTACKS)[number];
