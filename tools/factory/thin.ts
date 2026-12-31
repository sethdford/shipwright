/** What the thin template promises (ADR-0098): an agent that builds, one that reviews, and a pull request for a person. */
import { roleOf } from "./engineer";
import type { Rule } from "./rules";
import type { World } from "./world";

export const opensPull: Rule = ({ issues, pulls, mainCommits }) => [
  ...(pulls.length === issues.length && pulls.every((p) => p.state === "open")
    ? []
    : [`pull requests: ${pulls.map((p) => p.state).join(", ") || "none"}`]),
  ...(mainCommits.length > 0 ? ["a change reached main without a person"] : []),
];

export async function buildsAndReviews(w: World, over: () => boolean): Promise<readonly string[]> {
  while (!over()) await Bun.sleep(500);
  const roles = new Set(w.calls.map(({ call }) => roleOf(call.prompt)));
  return [...roles].sort().join() === "build,review"
    ? []
    : [`the model was asked to ${[...roles].join(", ") || "do nothing"}, not to build and review`];
}
