import { expect, test } from "bun:test";
import { FEATURES, type FeatureVector } from "./change-features";
import { PRIOR_MODEL, predict } from "./verifier-model";

const zero = Object.fromEntries(FEATURES.map((f) => [f, 0])) as Record<string, number>;

const x = (over: Partial<FeatureVector> = {}): FeatureVector =>
  ({ ...zero, ...over }) as FeatureVector;

test("the prior already scores the diagnosed failure modes low and a clean change high", () => {
  const clean = predict(PRIOR_MODEL, x({ conventionalTitle: 1, testsAdded: 1, size: 0.5 }));
  const artifacts = predict(PRIOR_MODEL, x({ runArtifacts: 1, size: 1.1, spread: 1 }));
  const chatter = predict(PRIOR_MODEL, x({ chatter: 1, noChange: 1 }));
  expect(clean).toBeGreaterThan(0.7);
  expect(artifacts).toBeLessThan(0.2);
  expect(chatter).toBeLessThan(0.02);
});
