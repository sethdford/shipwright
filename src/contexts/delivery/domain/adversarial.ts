/** What an adversarial round asks for, and which of its answers may count (ADR-0053). */

import { isTestPath } from "../../../shared/kernel/test-path";

/** A test that should pass when the change does what was asked, and that the attacker expects to fail. */
export interface Attack {
  readonly path: string;
  readonly content: string;
  readonly claim: string;
}

const MAX_TESTS = 3;
const MAX_CHARS = 20_000;

export const ATTACK_PROMPT = `You are an adversarial tester. The change below passed its tests and its reviews. Find what it gets wrong.

Read the code around the change. Look for inputs and orders of events that the requirements cover and the tests do not: limits, empty and very large values, wrong types, repeated and concurrent calls, failures halfway, and callers that the change breaks.

Then write tests that pass when the requirements are met and that you expect to fail on this change. Rules:
- At most ${MAX_TESTS} test files, each about one bug. Fewer is better, and none is a good answer.
- Only test what the requirements or the existing behaviour clearly call for. A test of your own taste is worthless.
- Use the project's test framework and folders. Each path must be new.
- You cannot run anything. Shipwright runs the tests, and a test that passes is dropped.

End with one fenced json block, and nothing after it:
\`\`\`json
{"tests":[{"path":"tests/example.test.ts","claim":"one sentence: what is wrong and when","content":"the whole test file"}]}
\`\`\``;

export const CONFIRM_PROMPT = `A tester claims to have found a bug in a change, and wrote a test for it. The test fails. Decide who is wrong: the change, or the test.

The test is VALID only when the requirements, or the behaviour before the change, clearly call for what it expects, and it fails because of that. It is INVALID when it cannot load, uses something that does not exist, or expects what nobody asked for. When you are not sure, it is INVALID.

Give one sentence of reasoning, then end with exactly one line: \`TEST: VALID\` or \`TEST: INVALID\`.`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Only a new test file inside the project: an attack must not replace code, settings or git files. */
export const isAttackPath = (path: string): boolean =>
  // A name that starts with a dash would be an option of the program that runs it.
  /^(?!-)[\w@.-]+(?:\/[\w@.-]+)*$/.test(path) &&
  !path.split("/").some((part) => /^(?:\.{1,2}|\.git|node_modules)$/.test(part)) &&
  isTestPath(path);

function toAttack(v: unknown): Attack | null {
  if (!isRecord(v)) return null;
  const { path, content, claim } = v;
  if (typeof path !== "string" || typeof content !== "string" || typeof claim !== "string") {
    return null;
  }
  const fits = content.trim() !== "" && content.length <= MAX_CHARS;
  return isAttackPath(path) && fits ? { path, content, claim: claim.slice(0, 500) } : null;
}

/** The usable tests of an answer; null when it holds no answer at all. */
export function parseAttacks(answer: string): readonly Attack[] | null {
  const start = answer.lastIndexOf("```json");
  const end = answer.lastIndexOf("```");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.slice(start + "```json".length, end));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.tests)) return null;
  const usable = parsed.tests.map(toAttack).filter((a) => a !== null);
  return [...new Map(usable.map((a) => [a.path, a])).values()].slice(0, MAX_TESTS);
}

/** The last line decides; bold or code marks around it do not matter. */
export const saysValid = (answer: string): boolean =>
  (answer.trim().split("\n").at(-1) ?? "").replace(/[*`\s]/g, "") === "TEST:VALID";

const describeEach = (proven: readonly Attack[]): readonly string[] =>
  proven.map((a) => [`### ${a.path}`, a.claim, "```", a.content.trimEnd(), "```"].join("\n"));

/** What the next build gets to read. */
export function describeAttacks(proven: readonly Attack[]): string {
  return [
    `Adversarial review: ${proven.length} failing test(s) show a bug in the change. Fix the code, and add each test to the project.`,
    ...describeEach(proven),
  ].join("\n\n");
}

/**
 * What a person gets to read when no build is left to repair the change. Notices and the event log
 * keep only the start (300 characters), the run's log only the end, so both say what to do. More
 * repair builds are on offer only when the run has a build stage (`canBuild`).
 */
export function describeStop(proven: readonly Attack[], branch: string, canBuild: boolean): string {
  const where = branch ? `branch \`${branch}\`` : "the run's branch";
  const why = canBuild ? "no repair build is left" : "the run has no build stage to repair it";
  return [
    `Adversarial review: ${proven.length} failing test(s) show a bug in the change, and ${why}. A person must fix the code by hand, add each test to the project, commit, and run \`shipwright pipeline resume\`.`,
    ...describeEach(proven),
    [
      "What a person must do next, in the checkout where the run started:",
      `- On ${where}, fix the code, add ${proven.map((a) => a.path).join(", ")} and commit. Then run \`shipwright pipeline resume\`, which runs the test(s) above again before it goes on.`,
      ...(canBuild
        ? ["- Or run `shipwright pipeline resume --self-heal 2` to allow 2 more repair builds."]
        : []),
      "- A run on GitHub Actions cannot resume from here: finish its branch by hand, or start a new run.",
    ].join("\n"),
  ].join("\n\n");
}
