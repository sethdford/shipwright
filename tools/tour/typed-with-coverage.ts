/**
 * Not a test of its own: the scorecard starts it once for each command that the tour types, because
 * only `bun test` can report which lines a program reached. It runs `src/cli.ts` with those words.
 */
import { test } from "bun:test";

const typed = process.env.TOUR_ARGV;
const LIMIT_MS = 170_000;

test.skipIf(!typed)(
  "a command of the tour",
  async () => {
    Bun.argv.splice(2, Bun.argv.length, ...JSON.parse(typed ?? "[]"));
    await import("../../src/cli");
  },
  LIMIT_MS,
);
