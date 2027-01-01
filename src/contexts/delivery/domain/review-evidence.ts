/**
 * What a run recorded about a change, as a map for its reviewers (ADR-0086). Reviewers who see only the
 * diff miss most planted faults; a map from each requirement to its evidence helps more than the whole
 * transcript does (arXiv:2611.31316). What the builder says about its work is a claim, never evidence.
 */

import { oneLine } from "../../../shared/kernel/text";
import { notByThisChange } from "./test-file-of";

/** One build of this run, from the lines that its loop printed. */
export interface BuildHistory {
  /** What failed or was refused on the way, and what the execution critic checked. */
  readonly happened: readonly string[];
  /** The builder's last message. */
  readonly claim: string;
}

const MAX_LINE = 400;
const MAX_CLAIM = 1_500;
const MAX_LINES = 40;
const MAX_BUILDS = 3;
const MAX_CRITERIA = 40;

/** Loop lines that say something about the change. The indented lines below one belong to it. */
const TELLING = /^ {2}(?:✗ |⚠ Probe critic |✓ Probe critic |⚠ Quality gate: )/;
const AGENT = /^ {2}Agent: (?:ok|error) — (.+)$/;

/** Reads a build loop's output. Agent text is on one line behind "Agent:", so it cannot pass for a loop line. */
export function readBuildHistory(output: string): BuildHistory {
  const happened: string[] = [];
  let claim = "";
  let inside = false;
  for (const line of output.split("\n")) {
    const said = AGENT.exec(line)?.[1];
    if (said) claim = oneLine(said, MAX_CLAIM);
    const below: boolean = inside && /^ {4}\S/.test(line);
    inside = TELLING.test(line) || below;
    if (inside) happened.push(`${below ? "  " : ""}${oneLine(line, MAX_LINE)}`);
  }
  return { happened: happened.slice(-MAX_LINES), claim };
}

/** The builds of this run with a new one; a file of another run starts again. */
export function addBuild(kept: unknown, runId: string, build: BuildHistory) {
  return { runId, builds: [...buildsOf(kept, runId), build].slice(-MAX_BUILDS) };
}

const isBuild = (b: unknown): b is BuildHistory => {
  const { happened, claim } = (b ?? {}) as Partial<Record<keyof BuildHistory, unknown>>;
  return typeof claim === "string" && Array.isArray(happened) && happened.every(isText);
};
const isText = (v: unknown): v is string => typeof v === "string";

export function buildsOf(kept: unknown, runId: string): readonly BuildHistory[] {
  const { runId: of, builds } = (kept ?? {}) as { runId?: unknown; builds?: unknown };
  return of === runId && Array.isArray(builds) ? builds.filter(isBuild) : [];
}

interface Lock {
  readonly criteria?: readonly { readonly id?: unknown; readonly text?: unknown }[];
  readonly tests?: readonly { readonly path?: unknown; readonly criteria?: readonly unknown[] }[];
}

/** Each requirement with the locked tests that say they check it. */
function requirementLines(lock: Lock | undefined): string[] {
  if (!Array.isArray(lock?.criteria)) return [];
  const tests = Array.isArray(lock.tests) ? lock.tests : [];
  const testsFor = (id: unknown) =>
    tests.filter((t) => Array.isArray(t.criteria) && t.criteria.includes(id)).map((t) => t.path);
  const lines = lock.criteria.slice(0, MAX_CRITERIA).map(({ id, text }) => {
    const paths = testsFor(id);
    const by = paths.length > 0 ? `locked test ${paths.join(", ")}` : "NO locked test";
    return `- ${oneLine(String(text), MAX_LINE)} -> ${by}`;
  });
  return ["Requirements and the tests that were locked for them before the build:", ...lines];
}

export interface RecordedRun {
  readonly lock?: Lock;
  readonly testCommand?: string;
  readonly testCounts?: unknown;
  readonly coverage?: string;
  readonly oldFailures: readonly string[];
  readonly builds: readonly BuildHistory[];
}

function resultLines(r: RecordedRun): string[] {
  if (!r.testCommand) return [];
  const counts = r.testCounts ? ` ${JSON.stringify(r.testCounts)}` : "";
  const old = r.oldFailures.slice(0, 20).map((name) => `- ${oneLine(name, MAX_LINE)}`);
  return [
    `Tests on exactly this change: \`${oneLine(r.testCommand, MAX_LINE)}\` ${old.length > 0 ? "failed only in the tests below" : "passed"}.${counts}`,
    ...(r.coverage ? [`Coverage: ${r.coverage}`] : []),
    ...(old.length > 0 ? [`Tests that ${notByThisChange(r.oldFailures)}:`, ...old] : []),
  ];
}

function buildLines(builds: readonly BuildHistory[]): string[] {
  return builds.flatMap((b, i) => [
    ...(b.happened.length > 0
      ? [
          `Build ${i + 1}: what failed, was refused or was checked on the way:`,
          ...b.happened.map((h) => `- ${h}`),
        ]
      : []),
    ...(b.claim ? [`Build ${i + 1}: the builder CLAIMS, unchecked: "${b.claim}"`] : []),
  ]);
}

/** The heading that {@link EVIDENCE_RULE} speaks of. */
const HEADING = "What this run recorded (a map of where to look, not proof):";

/** The map as text for the reviewers' data, or "" when the run recorded nothing. */
export function evidenceMap(r: RecordedRun): string {
  const lines = [...requirementLines(r.lock), ...resultLines(r), ...buildLines(r.builds)];
  return lines.length > 0 ? [HEADING, ...lines].join("\n") : "";
}

/** How a reviewer uses the map. Part of the instructions; the map itself is data. */
export const EVIDENCE_RULE =
  'When the data has a part "What this run recorded", use it to decide where to look. Take each requirement in turn: find the lines that meet it, and think of an input for which a wrong version would still pass the tests named there. Look hardest at requirements without a test and at what failed or was refused on the way. A passing test shows only what it asserts, and what the builder claims shows nothing: check it in the code.';
