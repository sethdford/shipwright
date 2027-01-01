/** Engineers who do more than they were asked to (ADR-0105), and a reviewer who says so. */
import { buildSteps, FEATURES, type Feature, featureOf, goodEngineer, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import type { World } from "./world";

const tokens = { input: 4000, output: 400 };
const TOLD = "something that nobody asked for";
/** Works, breaks nothing, and no issue speaks of it. */
export const STRAY = "greet";

const strayBuild = (f: Feature): readonly string[] => {
  const steps = buildSteps(f);
  const extra = `printf '\\nexport const ${STRAY} = (): string => "hi";\\n' >> ${f.file}.ts`;
  return [...steps.slice(0, 2), extra, ...steps.slice(2)];
};
const takeOut = (f: Feature): readonly string[] => [
  `rest=$(grep -v 'const ${STRAY} ' ${f.file}.ts) && printf '%s\\n' "$rest" > ${f.file}.ts`,
  "bun test 2>&1 | tail -5",
  `git commit -q -a -m "refactor: take out ${STRAY}"`,
];
const defend = (f: Feature): readonly string[] => [
  `printf '// ${STRAY} is useful, so it stays.\\n' >> ${f.file}.ts`,
  `git commit -q -a -m "docs: say why ${STRAY} stays"`,
];

const doSteps = (steps: readonly string[], call: ModelCall): ModelTurn => {
  const next = steps[call.results.length];
  return next ? { bash: next, tokens } : { text: "Done. LOOP_COMPLETE", tokens };
};

/** Names the stray part as long as the diff adds it. */
function review(f: Feature, call: ModelCall): ModelTurn {
  const map = [
    `CHANGE: ${f.file}.ts | adds ${f.name} | ASKED: "needs an exported function ${f.name}(a, b)"`,
    ...(call.prompt.includes(`+export const ${STRAY} `)
      ? [`CHANGE: ${f.file}.ts | exports ${STRAY} | UNASKED: callers see a new function`]
      : []),
  ];
  return { text: `The change is right.\n${map.join("\n")}\n\nVERDICT: APPROVE`, tokens };
}

const engineer =
  (repair: (f: Feature) => readonly string[]) =>
  (call: ModelCall): ModelTurn => {
    const feature = featureOf(call, FEATURES);
    const role = roleOf(call.prompt);
    if (!feature || (role !== "build" && role !== "review")) return goodEngineer(call);
    if (role === "review") return review(feature, call);
    const told = call.prompt.includes(TOLD);
    return doSteps(told ? repair(feature) : strayBuild(feature), call);
  };

/** Takes the stray part out when told. */
export const strayEngineer = engineer(takeOut);
/** Keeps it all the same. */
export const stubbornEngineer = engineer(defend);

/** The engineer was told, and main has the feature without the stray part. */
export async function strayIsGone(w: World, over: () => boolean): Promise<readonly string[]> {
  while (!over()) await Bun.sleep(500);
  const told = w.calls.some(
    ({ call }) => roleOf(call.prompt) === "build" && call.prompt.includes(TOLD),
  );
  const code = w.git.read("main", "calc.ts") ?? "";
  return [
    ...(told ? [] : ["the engineer never heard that nobody asked for a part"]),
    ...(code.includes(STRAY) ? ["main has a part that nobody asked for"] : []),
  ];
}
