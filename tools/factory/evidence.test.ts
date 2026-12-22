import { expect, test } from "bun:test";
import { stageCosts } from "./evidence";

test("stageCosts lists each stage that cost something, failed ones too", () => {
  const entry = (type: string, stage: string, costUsd: number) => ({
    stream: "run-1",
    type,
    at: 0,
    data: { stage, costUsd },
  });
  const journal = [
    entry("stage.completed", "intake", 0),
    entry("stage.completed", "build", 1.234),
    entry("stage.failed", "compound_quality", 0.5),
    entry("pipeline.cost", "all", 9),
  ];
  expect(stageCosts(journal)).toEqual([
    "run-1 build: $1.23",
    "run-1 compound_quality: $0.50, failed",
  ]);
});
