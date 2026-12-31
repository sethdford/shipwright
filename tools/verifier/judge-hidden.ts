/**
 * Whether a verifier may be believed, by rules that were written before the first paid run (ADR-0099).
 * Each repository is judged by a model that never saw a change of it.
 */
import { byCodeUnit } from "../../src/shared/kernel/order";
import { type Estimate, estimate } from "../benchmark/compare";
import { fitTo, predict } from "./fit";
import { FEATURE_SETS, type FeatureSet, type Labelled } from "./labels";

export const RULE = {
  /** It would merge at this chance or above. */
  mergeAt: 0.9,
  /** That many would-merge changes without one wrong: then at most 1 in 20 is wrong, with 95% certainty. */
  minWouldMerge: 60,
  minRepositories: 10,
} as const;

export interface Scored {
  readonly repo: string;
  readonly p: number;
  readonly solved: boolean;
}

export interface Hidden {
  readonly set: FeatureSet;
  readonly brier: number;
  /** The share of right and wrong pairs that it orders rightly; null without both kinds. */
  readonly auc: number | null;
  readonly wouldMerge: number;
  readonly wrongMerges: number;
  /** Changes of one repository are alike, so many from one prove less. */
  readonly mergeRepos: number;
  readonly scored: readonly Scored[];
}

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const miss = (s: Scored): number => (s.p - (s.solved ? 1 : 0)) ** 2;

function aucOf(scored: readonly Scored[]): number | null {
  const [right, wrong] = [scored.filter((s) => s.solved), scored.filter((s) => !s.solved)];
  if (right.length === 0 || wrong.length === 0) return null;
  return mean(right.flatMap((r) => wrong.map((w) => (Math.sign(r.p - w.p) + 1) / 2)));
}

/** Scores each change of `asked` with a model that learned from the other repositories in `data` only. */
export function scoreHidden(
  data: readonly Labelled[],
  set: FeatureSet,
  asked: readonly Labelled[] = data,
): Hidden {
  const features = FEATURE_SETS[set];
  const x = (d: Labelled) => features(d).map((f) => f.value);
  const pulls = data.slice(0, 1).flatMap((d) => features(d).map((f) => f.pull));
  const repos = [...new Set(asked.map((d) => d.repo))].sort(byCodeUnit);
  const scored = repos.flatMap((repo) => {
    const known = data.filter((d) => d.repo !== repo);
    const model = fitTo(
      known.map((d) => ({ x: x(d), y: d.solved ? 1 : 0 })),
      pulls,
    );
    return asked
      .filter((d) => d.repo === repo)
      .map((d) => ({ repo, p: predict(model, x(d)), solved: d.solved }));
  });
  const merges = scored.filter((s) => s.p >= RULE.mergeAt);
  return {
    ...{ set, scored, auc: aucOf(scored), brier: mean(scored.map(miss)) },
    ...{ wouldMerge: merges.length, wrongMerges: merges.filter((s) => !s.solved).length },
    mergeRepos: new Set(merges.map((s) => s.repo)).size,
  };
}

/** How much smaller the misses of `a` are than those of `b`; whole repositories are drawn again. */
export function gain(a: Hidden, b: Hidden): Estimate {
  const repos = [...new Set(a.scored.map((s) => s.repo))];
  const total = (h: Hidden, repo: string) => {
    const of = h.scored.filter((s) => s.repo === repo).map(miss);
    return { sum: of.reduce((x, y) => x + y, 0), n: of.length };
  };
  const pairs = repos.map((r) => ({ a: total(a, r), b: total(b, r) }));
  return estimate(pairs, (sample) => {
    const n = sample.reduce((s, p) => s + p.a.n, 0);
    return sample.reduce((s, p) => s + p.b.sum - p.a.sum, 0) / n;
  });
}

export interface Judgement {
  readonly baseline: Hidden;
  readonly full: Hidden;
  readonly gain: Estimate;
  /**
   * `stop`: no better than size and tests. `shadow`: better, but not proven safe. `ready for the final word`:
   * both, on changes that may have shaped it. `may decide`: both, on a set that was used for nothing else.
   */
  readonly verdict:
    | "too little data"
    | "stop"
    | "shadow"
    | "ready for the final word"
    | "may decide";
  readonly why: string;
}

function verdictOf(full: Hidden, g: Estimate, final: boolean): Pick<Judgement, "verdict" | "why"> {
  if (g.low <= 0)
    return {
      verdict: "stop",
      why: "on hidden repositories it is not clearly better than size and tests",
    };
  const { wouldMerge, wrongMerges, mergeRepos } = full;
  if (wrongMerges > 0)
    return { verdict: "shadow", why: `it would have merged ${wrongMerges} wrong changes` };
  if (wouldMerge < RULE.minWouldMerge)
    return {
      verdict: "shadow",
      why: `it would have merged only ${wouldMerge} changes, and ${RULE.minWouldMerge} are needed`,
    };
  if (mergeRepos < RULE.minRepositories)
    return {
      verdict: "shadow",
      why: `what it would have merged comes from only ${mergeRepos} repositories, and ${RULE.minRepositories} are needed`,
    };
  return {
    verdict: final ? "may decide" : "ready for the final word",
    why: `it would have merged ${wouldMerge} changes, all right`,
  };
}

/** What a verifier did in one repository. */
export interface InRepo {
  readonly repo: string;
  readonly changes: number;
  readonly miss: number;
  readonly wouldMerge: number;
  readonly wrongMerges: number;
}

/** The worst first: a rule that holds overall can still fail in one repository. */
export function byRepository({ scored }: Hidden): readonly InRepo[] {
  return [...new Set(scored.map((s) => s.repo))]
    .map((repo) => {
      const own = scored.filter((s) => s.repo === repo);
      const merges = own.filter((s) => s.p >= RULE.mergeAt);
      return {
        ...{ repo, changes: own.length, miss: mean(own.map(miss)), wouldMerge: merges.length },
        wrongMerges: merges.filter((s) => !s.solved).length,
      };
    })
    .sort((a, b) => b.wrongMerges - a.wrongMerges || b.miss - a.miss);
}

/** `final`: graded changes that nothing was learned from or chosen on. Without them it cannot get to decide. */
export function judge(data: readonly Labelled[], final?: readonly Labelled[]): Judgement {
  const asked = final ?? data;
  const repos = new Set(asked.map((d) => d.repo)).size;
  const kinds = new Set(data.map((d) => d.solved)).size;
  if (repos < 2 || kinds < 2)
    throw new Error(
      "the changes must come from two repositories or more, some right and some wrong",
    );
  const [baseline, full] = [
    scoreHidden(data, "size and tests", asked),
    scoreHidden(data, "everything", asked),
  ];
  const g = gain(full, baseline);
  const enough = repos >= RULE.minRepositories;
  const why = `${repos} repositories, and ${RULE.minRepositories} are needed`;
  return {
    ...{ baseline, full, gain: g },
    ...(enough
      ? verdictOf(full, g, final !== undefined)
      : { verdict: "too little data" as const, why }),
  };
}
