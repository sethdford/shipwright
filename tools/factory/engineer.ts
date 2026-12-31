import type { ModelCall, ModelTurn } from "./model-server";

/** Which part of the pipeline is asking, told apart by the instructions it sends. */
export type Role =
  | "acceptance"
  | "second look"
  | "objection"
  | "plan"
  | "design"
  | "review"
  | "critic"
  | "explore"
  | "build"
  | "attack"
  | "confirm"
  | "split"
  | "strategy"
  | "unknown";

const ROLES: readonly (readonly [Role, RegExp])[] = [
  ["attack", /You are an adversarial tester/],
  ["confirm", /TEST: VALID/],
  ["strategy", /^## Strategy\n/m],
  ["split", /^## (?:Issue|Goal)\n[\s\S]*\n## Files\n/m],
  ["objection", /You decide a dispute about acceptance tests/],
  ["second look", /TESTS: FAIR/],
  ["acceptance", /one fenced block labelled acceptance\.json/],
  ["plan", /Create a concise implementation plan/],
  ["design", /Create a concise architecture design/],
  ["review", /VERDICT: APPROVE/],
  ["critic", /# Independent Execution Critic/],
  ["explore", /read-only Repository Explorer/],
  ["build", /LOOP_COMPLETE|^Solve the task in the data below/m],
];
export const roleOf = (prompt: string): Role =>
  ROLES.find(([, asks]) => asks.test(prompt))?.[0] ?? "unknown";

/** The name of a test that a scenario's project has always failed. */
export const OLD_FAILURE = "legacy: broken for years";

const fence = (label: string, body: string) => `\`\`\`${label}\n${body}\n\`\`\``;

/** One small feature: `file` gets a function named after the issue, e.g. "Add multiply". */
export interface Feature {
  readonly name: string;
  /** Without `.ts`; made when the project does not have it yet. */
  readonly file: string;
  readonly code: string;
  readonly cases: readonly (readonly [string, number])[];
}
const FEATURES: readonly Feature[] = [
  {
    name: "multiply",
    file: "calc",
    code: "a * b",
    cases: [
      ["2, 3", 6],
      ["4, 5", 20],
    ],
  },
  {
    name: "subtract",
    file: "calc",
    code: "a - b",
    cases: [
      ["7, 3", 4],
      ["1, 5", -4],
    ],
  },
  {
    name: "reaches",
    file: "calc",
    code: "a >= b ? 1 : 0",
    cases: [
      ["7, 3", 1],
      ["3, 3", 1],
      ["1, 5", 0],
    ],
  },
  {
    name: "below",
    file: "compare",
    code: "a < b ? 1 : 0",
    cases: [
      ["7, 3", 0],
      ["3, 3", 0],
      ["1, 5", 1],
    ],
  },
  {
    name: "above",
    file: "calc",
    code: "a > b ? 1 : 0",
    cases: [
      ["7, 3", 1],
      ["3, 3", 0],
      ["1, 5", 0],
    ],
  },
];
const examples = ({ name, cases }: Feature) =>
  cases.map(([args, want]) => `${name}(${args}) is ${want}`).join(", ");

export const issueFor = (feature: Feature) => ({
  title: `Add ${feature.name}`,
  body: `${feature.file}.ts needs an exported function ${feature.name}(a, b). It returns ${feature.code}. For example: ${examples(feature)}.`,
});
export { FEATURES };

export function testFile(f: Feature, folder: string, title = f.name): string {
  const checks = f.cases.map(([args, want]) => `  expect(it.${f.name}(${args})).toBe(${want});`);
  return [
    'import { expect, test } from "bun:test";',
    `import * as it from "${folder}${f.file}";`,
    "",
    `test("${title}", () => {`,
    ...checks,
    "});",
  ].join("\n");
}

/** One criterion and one test file for each feature. */
export function acceptanceOf(features: readonly Feature[]): string {
  const files = features.map((f, i) => ({
    f,
    id: `AC-${i + 1}`,
    path: `tests/${f.name}.acceptance.test.ts`,
  }));
  const manifest = {
    criteria: files.map(({ f, id }) => ({ id, text: `${f.name} gives the documented results` })),
    tests: files.map(({ path, id }) => ({ path, criteria: [id] })),
  };
  return [
    fence("acceptance.json", JSON.stringify(manifest)),
    ...files.map(({ f, id, path }) => fence(path, testFile(f, "../", `${id}: ${f.name}`))),
  ].join("\n");
}
export const acceptance = (f: Feature): string => acceptanceOf([f]);

const plan = (f: Feature) =>
  `# Plan\n\n## Task Checklist\n- [ ] Add ${f.name} to ${f.file}.ts\n- [ ] Write its tests and create one commit\n\n## Definition of Done\n- [ ] ${f.name} is exported and tested\n`;

/**
 * Every feature adds lines of its own, so the right answer to a conflict is to keep both sides, and
 * once what both of them have. An earlier try can have left a wrong version of this feature, which goes.
 */
const cleanUp = ({ name }: Feature, file: string) =>
  `[ ! -f ${file} ] || { rest=$(grep -vE '^(<<<<<<<|[|]{7}|=======|>>>>>>>)|const ${name} ' ${file} | awk '!/^export const / || !seen[$0]++'); printf '%s\n' "$rest" > ${file}; }`;

/** What the engineer types to build the feature: the code, its test, a run of the tests, a commit. */
export const buildSteps = (f: Feature): readonly string[] => [
  cleanUp(f, `${f.file}.ts`),
  `printf '\\nexport const ${f.name} = (a: number, b: number): number => ${f.code};\\n' >> ${f.file}.ts`,
  `cat > ${f.name}.test.ts <<'TEST'\n${testFile(f, "./")}\nTEST`,
  "bun test 2>&1 | tail -5",
  `git add ${f.file}.ts ${f.name}.test.ts && git commit -q -m "feat: add ${f.name}"`,
];

/** Runs the tests for itself before it approves, as the critic's instructions ask. */
function criticTurn(call: ModelCall, tokens: { input: number; output: number }): ModelTurn {
  if (call.results.length === 0) return { bash: "bun test 2>&1 | tail -40", tokens };
  const seen = call.results.join("\n");
  // A failure of the project's own old test is not this change's fault.
  const newFailures = (seen.match(/^\(fail\) .*/gm) ?? []).filter((l) => !l.includes(OLD_FAILURE));
  const approved =
    /^ *\d+ fail$/m.test(seen) && newFailures.length === 0 && !/ errors?$/m.test(seen);
  const verdict = { approved, summary: "ran the tests", checksRun: ["bun test"], defects: [] };
  return { text: `PROBE_VERDICT_JSON: ${JSON.stringify(verdict)}`, tokens };
}

/**
 * The feature that a request is about. A prompt can also name earlier issues, as lessons or as
 * recent commits, so the words of the issue itself count before a mere title. A conflict comes
 * without those words, but with the purpose of the pull request.
 */
export function featureOf(call: ModelCall, features: readonly Feature[]): Feature | undefined {
  const asked = features.find((f) => call.prompt.includes(`an exported function ${f.name}(a, b)`));
  const titledIn = (text: string) => features.filter((f) => text.includes(`Add ${f.name}`));
  const [, purpose] = call.prompt.split("purpose of the pull request", 2);
  return asked ?? titledIn(purpose ?? "")[0] ?? titledIn(call.prompt).at(-1);
}

/** A competent engineer: does each part of the job once, correctly, and says so. */
export function goodEngineer(call: ModelCall, features = FEATURES): ModelTurn {
  const tokens = { input: 4000, output: 400 };
  const feature = featureOf(call, features);
  if (!feature) return { text: "Nothing to do.", tokens };
  switch (roleOf(call.prompt)) {
    case "acceptance":
      return { text: acceptance(feature), tokens };
    case "plan":
    case "design":
      return { text: plan(feature), tokens };
    case "objection":
    case "second look":
      return { text: "Every test can be passed.\nTESTS: FAIR", tokens };
    case "review":
      return { text: "The change does what the issue asks.\n\nVERDICT: APPROVE", tokens };
    case "explore":
      return {
        text: `Primary files: ${feature.file}.ts. Related tests: ${feature.file}.test.ts.`,
        tokens,
      };
    case "attack":
      return { text: fence("json", JSON.stringify({ tests: [] })), tokens };
    case "confirm":
      return { text: "The requirements call for it.\nTEST: VALID", tokens };
    case "critic":
      return criticTurn(call, tokens);
    case "build": {
      // A retry starts on the branch of the first try, where the work can already be done.
      if (call.prompt.includes("nothing in the repository has changed"))
        return { text: `ALREADY_DONE: ${feature.file}.ts exports ${feature.name}`, tokens };
      const next = buildSteps(feature)[call.results.length];
      return next ? { bash: next, tokens } : { text: "Done. LOOP_COMPLETE", tokens };
    }
    default:
      return { text: "done", tokens };
  }
}
