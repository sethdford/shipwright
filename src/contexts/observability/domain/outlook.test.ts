import { expect, test } from "bun:test";
import { pastRuns } from "../../../shared/kernel/past-runs";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import { outlookFor, verdictOnOutlook } from "./outlook";

/** Fourteen runs that built for 10 minutes and shipped, six that built for an hour and did not. */
const past = pastRuns(
  manyRuns(20, (i, ago) =>
    i % 3 === 0 && i < 18
      ? endedRun(ago, false, {}, [["build", 60]])
      : endedRun(ago, true, {}, [
          ["build", 10],
          ["test", 2],
        ]),
  ),
);
const verdictAt = (stage: string, minutes: number) => {
  const place = { stage, secondsInStage: minutes * 60 };
  return verdictOnOutlook(outlookFor(place, past), place);
};

test("says nothing before ten runs have ended", () => {
  const place = { stage: "build", secondsInStage: 1 };
  expect(outlookFor(place, past.slice(0, 9))).toBeNull();
  expect(verdictOnOutlook(null, place)).toBe("unknown");
});

test("counts the runs that were in this place for as long", () => {
  expect(outlookFor({ stage: "build", secondsInStage: 300 }, past)).toMatchObject({
    ...{ recent: 20, alike: 20, stageUsualS: 600, stageSlowS: 600, toFinishS: 420 },
    // 14 runs of 12 minutes and 6 of an hour, for 14 that shipped.
    freshStartS: Math.round((14 * 720 + 6 * 3600) / 14),
  });
  expect(outlookFor({ stage: "build", secondsInStage: 1200 }, past)).toMatchObject({
    ...{ alike: 6, toFinishS: null },
  });
});

test("a normal run goes on, and one where only failures ever were is not worth going on", () => {
  expect(verdictAt("build", 5)).toBe("continue");
  expect(verdictAt("build", 20)).toBe("abort");
  // Nobody was ever there for so long: too little to end it.
  expect(verdictAt("build", 90)).toBe("warn");
});

test("too few runs alike call for a person, never for ending the run", () => {
  const few = pastRuns(
    manyRuns(20, (i, ago) => endedRun(ago, i > 3, {}, [["build", i > 3 ? 10 : 60]])),
  );
  const place = { stage: "build", secondsInStage: 1200 };
  expect(outlookFor(place, few)?.alike).toBe(4);
  expect(verdictOnOutlook(outlookFor(place, few), place)).toBe("intervene");
});
