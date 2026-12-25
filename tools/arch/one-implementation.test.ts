import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { copiedFunctions } from "./one-implementation";

const ROOT = resolve(import.meta.dir, "../..");
const NOT_CHECKED = /\.test\.ts$|\.generated\.ts$|\/node_modules\/|\/dist\/|^src\/testing\//;

async function sourcesIn(folder: string) {
  const paths = [...new Bun.Glob(`${folder}/**/*.ts`).scanSync({ cwd: ROOT })];
  const checked = paths.filter((path) => !NOT_CHECKED.test(path));
  return Promise.all(
    checked.map(async (path) => ({ path, text: await Bun.file(join(ROOT, path)).text() })),
  );
}

// The dashboard and src/ may not import each other (F3), so each is checked by itself.
test.each(["src", "dashboard"])("no function in %s has a copy in another file", async (folder) => {
  const sources = await sourcesIn(folder);
  expect(sources.length).toBeGreaterThan(50);
  const copies = copiedFunctions(sources).map((places) => `copies: ${places.join(", ")}`);
  // Keep one, in src/shared/kernel (pure), src/adapters or the context that owns the job (ADR-0070).
  expect(copies).toEqual([]);
});

const FIRST = `export function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, value);
}
`;

const copiesOf = (other: string) =>
  copiedFunctions([
    { path: "a.ts", text: FIRST },
    { path: "b.ts", text: other },
  ]);

test("finds a copy with other names, layout and comments", () => {
  const renamed = `// mine
function atLeastZero(
  share: number,
): number {
  if (!Number.isFinite(share)) return 0; // no number
  return Math.max(0, share);
}
`;
  expect(copiesOf(renamed)).toEqual([["a.ts#clamp", "b.ts#atLeastZero"]]);
});

test("finds a copy that is an arrow function", () => {
  const arrow = (name: string) => `const ${name} = (path: string) => {
  const text = read(path);
  return text.trim();
};
`;
  const found = copiedFunctions([
    { path: "a.ts", text: arrow("load") },
    { path: "b.ts", text: arrow("open") },
  ]);
  expect(found).toEqual([["a.ts#load", "b.ts#open"]]);
});

test("leaves functions alone that differ in a value, a property or a call, or are short", () => {
  expect(copiesOf(FIRST.replace("return 0", "return 1"))).toEqual([]);
  expect(copiesOf(FIRST.replace("Math.max", "Math.min"))).toEqual([]);
  const short = "function f(a: string) {\n  return a;\n}\n";
  expect(
    copiedFunctions([
      { path: "a.ts", text: short },
      { path: "b.ts", text: short },
    ]),
  ).toEqual([]);
  expect(copiedFunctions([{ path: "a.ts", text: FIRST + FIRST }])).toEqual([]);
});
