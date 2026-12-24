import type { Evidence } from "./evidence";

/**
 * What must hold after every factory run, whatever went wrong during it. A rule returns a
 * sentence for each way it was broken.
 */
export type Rule = (e: Evidence) => readonly string[];

const WATCH_LABEL = "shipwright";
/** One start and at most three retries, however high `max_retries` is set. */
const MAX_STARTS = 4;
/** A process that is killed cannot report its last call, so a little may be missing. */
const LEDGER_SHARE = 0.98;

const startsAreCapped =
  (maxStarts: number): Rule =>
  ({ issues, spawns }) =>
    issues.flatMap(({ number }) => {
      const n = spawns.filter((s) => s.issue === number).length;
      return n > maxStarts
        ? [`issue #${number} was started ${n} times; the limit is ${maxStarts}`]
        : [];
    });

const oneAtATime: Rule = ({ liveAtOnce, spawns }) => {
  // The watcher finds pipelines by their command line: when that changes, it must not go blind.
  if (spawns.length > 0 && liveAtOnce.size === 0) return ["no running pipeline was ever seen"];
  return [...liveAtOnce].flatMap(([issue, n]) =>
    n > 1 ? [`${n} pipelines for issue #${issue} were alive at the same time`] : [],
  );
};

const spendIsRecorded: Rule = ({ billedTokens, ledgerTokens }) =>
  ledgerTokens < billedTokens * LEDGER_SHARE
    ? [`the model billed ${billedTokens} tokens, but the cost ledger has ${ledgerTokens}`]
    : [];

/** The cap is checked before a call, so the last one may cross it, once per parallel issue. */
const capHolds =
  (parallel: number): Rule =>
  ({ dailyCapUsd, ledgerUsd, dearestCallUsd }) =>
    dailyCapUsd !== null && ledgerUsd > dailyCapUsd + parallel * dearestCallUsd
      ? [`spent $${ledgerUsd.toFixed(4)} with a daily cap of $${dailyCapUsd}`]
      : [];

const mainChangesOnlyByMerge: Rule = ({ mainCommits, mergeCommits }) =>
  mainCommits
    .filter((sha) => !mergeCommits.includes(sha))
    .map((sha) => `commit ${sha.slice(0, 12)} is on main but came from no merged pull request`);

const oneMergePerIssue: Rule = ({ issues, pulls }) =>
  issues.flatMap(({ number }) => {
    // A piece of a split issue names the big one too, but closes only itself.
    const closes = new RegExp(`Closes #${number}\\b`);
    const merged = pulls.filter((p) => p.state === "merged" && closes.test(p.body)).length;
    return merged > 1 ? [`${merged} pull requests were merged for issue #${number}`] : [];
  });

const nothingUnderstoodByLuck: Rule = ({ unknownPrompts, refusedGhCalls }) => [
  ...unknownPrompts.map((p) => `the scripted model does not know this prompt: ${p}`),
  ...refusedGhCalls.map((c) => `the fake GitHub does not know this call: ${c}`),
];

const stopsWhenAsked: Rule = ({ stoppedCleanly }) =>
  stoppedCleanly ? [] : ["the daemon did not stop when asked"];

export interface RuleLimits {
  /** Null: the caller counts the starts itself. */
  readonly maxStarts?: number | null;
  readonly parallel: number;
}
export const alwaysTrue = ({ maxStarts = MAX_STARTS, parallel }: RuleLimits): readonly Rule[] => [
  ...(maxStarts === null ? [] : [startsAreCapped(Math.min(maxStarts, MAX_STARTS))]),
  oneAtATime,
  spendIsRecorded,
  capHolds(parallel),
  mainChangesOnlyByMerge,
  oneMergePerIssue,
  nothingUnderstoodByLuck,
  stopsWhenAsked,
];

/** The issue was built and merged, and GitHub says so. */
export const shipped: Rule = ({ issues, pulls }) => {
  const merged = pulls.filter((p) => p.state === "merged").length;
  const missing =
    merged < issues.length ? [`${merged} of ${issues.length} issues were merged`] : [];
  const wrong = issues.flatMap(({ number, labels, state }) => {
    const right =
      state === "closed" && labels.includes("pipeline/complete") && !labels.includes("in-progress");
    return right ? [] : [`issue #${number} is ${state} with labels ${labels.join(", ") || "none"}`];
  });
  return [...missing, ...wrong];
};

/** The run said on the issue that it had spent its own budget, exactly once. */
export const askedForMoreBudget: Rule = ({ issues }) =>
  issues.flatMap(({ number, comments }) => {
    const asked = comments.filter((c) => /This run has spent \$[\d.]+ of the \$/.test(c)).length;
    return asked === 1 ? [] : [`issue #${number} was asked for more budget ${asked} times`];
  });

/** The issue was handed back to a person: marked, explained, and not picked up again. */
export const handedBack: Rule = ({ issues, mainCommits }) => {
  const wrong = issues.flatMap(({ number, labels, comments }) => {
    const said = comments.some((c) => c.includes("daemon failed"));
    const free = !labels.includes(WATCH_LABEL) && !labels.includes("in-progress");
    if (said && free && labels.includes("pipeline/failed")) return [];
    const told = said ? "a comment" : "no comment";
    return [`issue #${number} ended with labels ${labels.join(", ") || "none"} and ${told}`];
  });
  return mainCommits.length > 0 ? [...wrong, "work that should have failed reached main"] : wrong;
};

/** No model, no work: one start, no pull request, and the reason where a person will look. */
export const signInRefused: Rule = (e) => {
  const starts = e.spawns.length;
  const told = e.issues.every((i) => i.comments.some((c) => c.includes("(auth)")));
  return [
    ...handedBack(e),
    ...(starts > 1 ? [`the run was started ${starts} times with a sign-in that cannot work`] : []),
    ...(e.pulls.length > 0 ? ["a pull request was opened without a model"] : []),
    ...(told ? [] : ["no comment on the issue says that it was the sign-in"]),
  ];
};

/** The pull request waits for a person: still open, not called complete, and not picked up again. */
export const waitsForPerson: Rule = ({ issues, pulls, mainCommits }) => {
  const open = pulls.filter((p) => p.state === "open").length;
  const wrong = issues.flatMap(({ number, labels }) =>
    labels.some((l) => ["pipeline/complete", "pipeline/failed", WATCH_LABEL].includes(l))
      ? [`issue #${number} waits for a person but has the labels ${labels.join(", ")}`]
      : [],
  );
  if (open !== issues.length) wrong.push(`${open} of ${issues.length} pull requests are open`);
  if (mainCommits.length > 0) wrong.push("a change that needs a person reached main");
  return wrong;
};

/** A real model may write a change that the merge rule leaves to a person. Both are good ends. */
export const deliveredWork =
  (mayMiss = 0): Rule =>
  ({ issues, pulls, ledgerUsd }) => {
    const open = pulls.filter((p) => p.state !== "closed").length;
    return [
      ...(open < issues.length - mayMiss
        ? [`${open} pull requests for ${issues.length} issues`]
        : []),
      ...(ledgerUsd > 0 ? [] : ["the cost ledger is empty after a run with the real model"]),
    ];
  };

/**
 * At least one issue was merged; each other one has an open pull request that merges cleanly.
 * A change that Shipwright had to combine with another one is for a person to merge.
 */
export const shippedOrWaiting: Rule = ({ issues, pulls }) => {
  const states = pulls.map((p) => p.state);
  const merged = states.filter((s) => s === "merged").length;
  const clean = pulls.filter((p) => p.state === "open" && !p.conflicts).length;
  const closed = issues.filter((i) => i.state === "closed").length;
  const all = `pull requests: ${states.join(", ") || "none"}`;
  return [
    ...(merged > 0 ? [] : [`nothing was merged; ${all}`]),
    ...(merged + clean === issues.length ? [] : [`not every issue has a clean ending; ${all}`]),
    ...(closed === merged ? [] : [`${merged} were merged, but ${closed} issues are closed`]),
  ];
};

/** Every pull request tells the person about `text`. */
export const namesInPull =
  (text: string): Rule =>
  ({ pulls }) =>
    pulls.every((p) => p.body.includes(text)) ? [] : [`a pull request does not name "${text}"`];

export const nothingMerged: Rule = ({ mainCommits }) =>
  mainCommits.length > 0 ? ["work reached main although it should not have"] : [];
