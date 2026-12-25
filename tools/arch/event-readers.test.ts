import { expect, test } from "bun:test";
import schema from "../../config/event-schema.json";

/**
 * Names that only older logs hold, or that nothing writes yet. A view that waits for an event that
 * no run writes stays empty for ever, and looks as if nothing had happened. Never add one.
 */
const NOT_WRITTEN = [
  "compound.cycle",
  "context.budget",
  "cost.savings",
  "daemon.retry_exhausted",
  "file.modified",
  "intelligence.cache_miss",
  "intelligence.prediction",
  "strategic.cycle_complete",
  "strategic.issue_created",
  "test.failed",
  "test.passed",
  "token.cost",
];
const NAME = "([a-z_]+\\.[a-z0-9_]+)";
/** `event.type === "x"` and `case "x":`. */
const READS = new RegExp(`\\b[tT]ype\\s*[!=]==\\s*"${NAME}"|\\bcase "${NAME}":`, "g");
const NAMED = new RegExp(`["'\`\\s]${NAME}["'\`\\s:]`, "g");

const names = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].flatMap((m) => m.slice(1).filter(Boolean) as string[]);

async function sources(): Promise<readonly string[]> {
  const places = ["{src,dashboard,tools}/**/*.ts", "scripts/**/*.sh", ".github/workflows/*.yml"];
  const files = places.flatMap((p) => [...new Bun.Glob(p).scanSync({ dot: true })]);
  const skip = /[.-]test\.(ts|sh)$|node_modules|\/dist\/|^src\/testing\/|^tools\/factory\//;
  return Promise.all(files.filter((f) => !skip.test(f)).map((file) => Bun.file(file).text()));
}

test("something writes every event that a view or a rule looks for", async () => {
  const texts = await sources();
  const read = new Set(texts.flatMap((text) => names(text, READS)));
  // Every other mention of the name counts as writing it.
  const written = new Set(texts.flatMap((text) => names(text.replace(READS, ""), NAMED)));
  const known = new Set(Object.keys(schema.event_types));
  const isEvent = (name: string) => known.has(name) || name.split(".").length === 2;
  const missing = [...read].filter((name) => isEvent(name) && !written.has(name));
  expect(missing.sort()).toEqual(NOT_WRITTEN);
});
