/**
 * Splits a change into claims: one sentence of the issue each, with the parts of the change that are said to
 * do it and to test it. A reviewer who holds one claim against its evidence sees what a general brief misses.
 */
import { z } from "zod";

export const MAX_CLAIMS = 5;
const MAX_EVIDENCE = 120_000;

const Parts = z.array(z.number().int()).max(40);
export const Split = z.object({
  claims: z.array(z.object({ sentence: z.string().max(1000), code: Parts, tests: Parts })).max(20),
});

export const SPLIT_ASK = [
  "You prepare the review of a change; you do not judge it. The data holds an issue and a change whose parts are numbered.",
  `List at most ${MAX_CLAIMS} claims that the change must live up to, the most important first. For each give:`,
  "- sentence: one sentence of the issue that says what must be true afterwards, copied exactly. Prefer the ones that are easy to get wrong.",
  "- code: the numbers of the parts that implement it. None when you find none.",
  "- tests: the numbers of the parts that test it. None when you find none.",
].join("\n");

export const CLAIM_ASK = [
  "Hold one claim against its evidence. The data holds one sentence of an issue, the lines of a change that are said to do what it asks, and the tests that are said to check it.",
  "Look first for a case that the sentence covers and the lines get wrong. Then score from 0 (surely false) to 10 (surely true), or null when the evidence cannot tell:",
  "- code: the lines do what the sentence asks, in every case that it covers.",
  "- test: the tests would fail if the lines did not.",
].join("\n");

export const SAFE_ASK = [
  "The data holds an issue and a change. Judge one statement only: whatever worked before and is not named in the issue still works the same.",
  "Look first for a caller, an input or a setting that now behaves differently. Then score it from 0 (surely false) to 10 (surely true), or null when the change cannot tell.",
].join("\n");

const score = z.number().min(0).max(10).nullable();
export const ClaimScore = z.object({ code: score, test: score });
export const SafeScore = z.object({ safe: score });

export interface Claim {
  readonly sentence: string;
  readonly code: readonly string[];
  readonly tests: readonly string[];
}

/** Every hunk by itself, with the name of its file. */
export function partsOf(patch: string): readonly string[] {
  return patch.split(/^(?=diff --git )/m).flatMap((file) => {
    if (!file.startsWith("diff --git ")) return [];
    const [head = "", ...hunks] = file.split(/^(?=@@ )/m);
    const name = head.split("\n")[0] ?? "";
    return hunks.length > 0 ? hunks.map((h) => `${name}\n${h}`) : [head];
  });
}

export const numbered = (parts: readonly string[]): string =>
  parts
    .map((p, i) => `[${i + 1}] ${p}`)
    .join("\n")
    .slice(0, MAX_EVIDENCE);

const plain = (text: string): string => text.replace(/\s+/g, " ").trim();
const titleOf = (issue: string): string => plain(issue.split("\n").find((l) => l.trim()) ?? "");

/** Only sentences that the issue really holds. When none is left the whole change answers for its title. */
export function claimsFrom(split: z.infer<typeof Split>, issue: string, parts: readonly string[]) {
  const said = plain(issue);
  const pick = (numbers: readonly number[]) =>
    [...new Set(numbers)].flatMap((n) => parts[n - 1] ?? []);
  const claims: Claim[] = split.claims
    .map((c) => ({ sentence: plain(c.sentence), code: pick(c.code), tests: pick(c.tests) }))
    .filter((c) => c.sentence !== "" && said.includes(c.sentence))
    .slice(0, MAX_CLAIMS);
  return claims.length > 0 ? claims : [{ sentence: titleOf(issue), code: parts, tests: [] }];
}

export function claimData(claim: Claim, issue: string, parts: readonly string[]): string {
  // The one who split the change may have missed them, so the reviewer gets to look for them.
  const code =
    claim.code.length > 0
      ? claim.code.join("\n")
      : `(nobody found lines for it; this is the whole change)\n${parts.join("\n")}`;
  const tests = claim.tests.length > 0 ? claim.tests.join("\n") : "(the change has none for it)";
  return [
    `## Issue\n${titleOf(issue)}`,
    `## Sentence\n${claim.sentence}`,
    `## Lines\n${code.slice(0, MAX_EVIDENCE)}`,
    `## Tests\n${tests.slice(0, MAX_EVIDENCE)}`,
  ].join("\n\n");
}
