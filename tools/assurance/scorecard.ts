/**
 * The scorecard: for each command, how much of its code the tests run and what Sonar's rules find.
 *
 *   bun tools/assurance/scorecard.ts                    measure, fail when a command got worse
 *   bun tools/assurance/scorecard.ts --write            measure, then write the baseline and the page
 *   bun tools/assurance/scorecard.ts --against <ref>    fail when the baseline was loosened since <ref>
 *   bun tools/assurance/scorecard.ts --page [--check]   write (or check) the page from the baseline
 *
 * `--only sonar` or `--only tests` checks one half; the baseline needs both. CI runs them beside each other.
 * `--reuse <dir>` keeps the reports in <dir> and reuses those that are already there.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { baselineAt } from "../arch/baseline-history";
import { commandSources } from "./command-graph";
import { HALVES, type Half, measure, sourceFiles } from "./measure";
import { type Measured, outdated, regressions, type Scores, scoreFiles } from "./score";
import { renderPage } from "./scorecard-page";

const ROOT = resolve(import.meta.dir, "../..");
const BASELINE = "tools/assurance/scorecard-baseline.json";
const PAGE = join(ROOT, "docs/reference/command-scorecard.md");

/** Code that belongs to no single command is scored by area, so nothing in `src/` goes unscored. */
function areaOf(file: string): string {
  const [, layer = "", area = ""] = file.split("/");
  return area.includes(".") || !area ? `src/${layer}` : `src/${layer}/${area}`;
}

function scoreAll(measured: Measured): Scores {
  const commands = commandSources();
  const behindCommands = new Set([...commands.values()].flat());
  const areas = new Map<string, string[]>();
  for (const file of sourceFiles().filter((f) => !behindCommands.has(f))) {
    areas.set(areaOf(file), [...(areas.get(areaOf(file)) ?? []), file]);
  }
  const rows = [...commands, ...areas].map(
    ([name, files]) => [name, scoreFiles(files, measured)] as const,
  );
  return Object.fromEntries(rows.sort(([a], [b]) => a.localeCompare(b)));
}

function readBaseline(): Scores {
  const path = join(ROOT, BASELINE);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function fail(title: string, problems: readonly string[]): never {
  console.error(`✗ ${title}\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}

function checkAgainst(ref: string): void {
  const base = baselineAt(ref, BASELINE, ROOT) as unknown as Scores | undefined;
  const loosened = base ? regressions(readBaseline(), base) : [];
  if (loosened.length > 0) fail(`The scorecard baseline was loosened since ${ref}`, loosened);
  console.log(`✓ No command's baseline is looser than on ${ref}`);
}

function page(check: boolean): void {
  const text = renderPage(readBaseline(), commandSources());
  if (!check) writeFileSync(PAGE, text);
  else if (!existsSync(PAGE) || readFileSync(PAGE, "utf8") !== text) {
    fail("docs/reference/command-scorecard.md is stale", ["Run `bun run docs:gen`"]);
  }
}

function halfOf(name: string | undefined): Half {
  const half = HALVES.find((h) => h === name);
  if (!half) throw new Error(`--only needs one of: ${HALVES.join(", ")}`);
  return half;
}

async function main(args: readonly string[]): Promise<void> {
  const flagValue = (flag: string) =>
    args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const ref = flagValue("--against");
  if (ref) return checkAgainst(ref);
  if (args.includes("--page")) return page(args.includes("--check"));
  const only = args.includes("--only") ? halfOf(flagValue("--only")) : undefined;
  if (only && args.includes("--write")) throw new Error("--write needs both halves");
  const measured = await measure(flagValue("--reuse"), only);
  const now = scoreAll(measured);
  if (args.includes("--write")) {
    writeFileSync(join(ROOT, BASELINE), `${JSON.stringify(now, null, 2)}\n`);
    return page(false);
  }
  const worse = regressions(now, readBaseline());
  if (worse.length > 0)
    fail("The code behind these commands got worse", [...worse, ...measured.found]);
  // The tests alone say nothing about findings, so none of them "fell".
  const stale = only === "tests" ? [] : outdated(now, readBaseline());
  if (stale.length > 0) fail("Record this: bun run scorecard --write", stale);
  const what = only ? ` (only ${only})` : "";
  console.log(
    `✓ ${Object.keys(now).length} commands and areas are at or above their baseline${what}`,
  );
}

await main(process.argv.slice(2));
