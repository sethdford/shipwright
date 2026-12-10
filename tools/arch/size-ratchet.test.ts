import { expect, test } from "bun:test";
import {
  checkBudgets,
  checkScopedBudgets,
  measure,
  nextBaseline,
  nextScopedBaseline,
  parseBashFunctions,
} from "./size-ratchet";

const longFn = `export function big() {\n${"  const a = 1;\n".repeat(45)}}\n`;

test("measures file lines and function lines", () => {
  const m = measure("x.ts", longFn);
  expect(m.fileLines).toBe(47);
  expect(m.functions).toEqual([{ id: "x.ts#big", lines: 47 }]);
});

test("new violations fail; baselined ones may shrink but not grow", () => {
  const m = measure("x.ts", longFn);
  expect(checkBudgets([m], { files: {}, functions: {} })).toEqual([
    "x.ts#big is 47 lines (limit 40). Split it into smaller functions.",
  ]);
  expect(checkBudgets([m], { files: {}, functions: { "x.ts#big": 47 } })).toEqual([]);
  expect(checkBudgets([m], { files: {}, functions: { "x.ts#big": 46 } })).toEqual([
    "x.ts#big grew to 47 lines (baseline 46). Baselined code may only shrink.",
  ]);
});

const body = (n: number) => `{\n${"  const a = 1;\n".repeat(n)}}`;

test("function ids are unique and deterministic for repeated names", () => {
  const text = [
    `class A { run() ${body(2)} }`,
    `class B { run() ${body(2)} run() ${body(2)} }`,
    `const f = () => ${body(2)};`,
    `function g() { const h = () => ${body(2)}; return h; }`,
    `export default function () ${body(2)}`,
    `foo(() => ${body(2)});`,
    `foo(() => ${body(2)});`,
    `function dup() ${body(2)}`,
    `function dup() ${body(2)}`,
  ].join("\n");
  const ids = measure("y.ts", text).functions.map((f) => f.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(
    expect.arrayContaining([
      "y.ts#A.run",
      "y.ts#B.run",
      "y.ts#B.run#2",
      "y.ts#f",
      "y.ts#g.h",
      "y.ts#g",
      "y.ts#dup",
      "y.ts#dup#2",
    ]),
  );
  expect(measure("y.ts", text).functions.map((f) => f.id)).toEqual(ids);
});

const ids = (text: string) => measure("z.ts", text).functions.map((f) => f.id);

test("accessors, object-literal methods, class expressions and computed names", () => {
  const text = [
    `class C { get v() ${body(1)} set v(x: number) ${body(1)} [Symbol.iterator]() ${body(1)} }`,
    `const h1 = { run() ${body(1)}, go: () => ${body(1)} };`,
    `const K = class { m() ${body(1)} };`,
  ].join("\n");
  expect(ids(text)).toEqual([
    "z.ts#C.get:v",
    "z.ts#C.set:v",
    "z.ts#C.[Symbol.iterator]",
    "z.ts#h1.run",
    "z.ts#h1.go",
    "z.ts#K.m",
  ]);
});

test("callbacks are named by callee and argument index", () => {
  const text = `function f() { setTimeout(() => ${body(1)}, 1); xs.map((x) => ${body(1)}); }`;
  expect(ids(text)).toEqual(["z.ts#f", "z.ts#f.<setTimeout-arg0>", "z.ts#f.<map-arg0>"]);
});

test("handles overloads, abstract methods, private methods, comments and unicode prefixes", () => {
  const text = [
    `function ov(x: number): number;`,
    `function ov(x: string): string;`,
    `function ov(x: number | string) ${body(1)}`,
    `abstract class Base { abstract go(): void; /* — café — */ get val() ${body(1)} #priv() ${body(1)} }`,
    `function run() { foo(a, /* c */ () => ${body(1)},); new Thing(1, () => ${body(1)}); }`,
  ].join("\n");
  expect(ids(text)).toEqual([
    "z.ts#ov",
    "z.ts#Base.get:val",
    "z.ts#Base.#priv",
    "z.ts#run",
    "z.ts#run.<foo-arg1>",
    "z.ts#run.<Thing-arg1>",
  ]);
});

test("inserting a small callback above a large one keeps the large one's id", () => {
  const large = `setTimeout(() => ${body(50)}, 1);`;
  const before = measure("z.ts", `function f() { ${large} }`).functions;
  const after = measure("z.ts", `function f() { xs.map((x) => x); ${large} }`).functions;
  const pick = (fs: typeof before) => fs.find((f) => f.lines > 40);
  expect(pick(after)).toEqual(pick(before));
});

test("stale and loose baseline entries fail", () => {
  const m = measure("x.ts", longFn);
  expect(checkBudgets([m], { files: {}, functions: { "x.ts#big": 47, "x.ts#gone": 60 } })).toEqual([
    "remove stale baseline entry x.ts#gone",
  ]);
  expect(checkBudgets([m], { files: {}, functions: { "x.ts#big": 60 } })).toEqual([
    "tighten baseline x.ts#big to 47",
  ]);
  expect(checkBudgets([m], { files: { "gone.ts": 400 }, functions: { "x.ts#big": 47 } })).toEqual([
    "remove stale baseline entry gone.ts",
  ]);
});

test("write mode: absent baseline records everything over budget", () => {
  const m = measure("x.ts", longFn);
  expect(nextBaseline([m], undefined)).toEqual({
    baseline: { files: {}, functions: { "x.ts#big": 47 } },
  });
});

test("write mode refuses new violations and raised values, but tightens and prunes", () => {
  const m = measure("x.ts", longFn);
  expect(nextBaseline([m], { files: {}, functions: {} })).toEqual({
    errors: ["refusing to baseline new violation x.ts#big (47 lines)"],
  });
  expect(nextBaseline([m], { files: {}, functions: { "x.ts#big": 45 } })).toEqual({
    errors: ["refusing to raise baseline x.ts#big from 45 to 47"],
  });
  expect(nextBaseline([m], { files: {}, functions: { "x.ts#big": 60, "x.ts#gone": 99 } })).toEqual({
    baseline: { files: {}, functions: { "x.ts#big": 47 } },
  });
});

test("parseBashFunctions extracts deterministic ids and line counts", () => {
  const stream = [
    JSON.stringify({
      file: "scripts/a.sh",
      text: "foo() {\n  echo hi\n}",
      range: { start: { line: 10 }, end: { line: 12 } },
    }),
    JSON.stringify({
      file: "scripts/a.sh",
      text: "function bar {\n  echo bye\n}",
      range: { start: { line: 20 }, end: { line: 70 } },
    }),
    JSON.stringify({
      file: "scripts/a.sh",
      text: "foo() {\n  echo dup\n}",
      range: { start: { line: 80 }, end: { line: 85 } },
    }),
  ].join("\n");
  expect(parseBashFunctions(stream).get("scripts/a.sh")).toEqual([
    { id: "scripts/a.sh#foo", lines: 3 },
    { id: "scripts/a.sh#bar", lines: 51 },
    { id: "scripts/a.sh#foo#2", lines: 6 },
  ]);
});

test("scoped baseline seeds newly added scopes while keeping existing scopes strict", () => {
  const srcSmall = measure("src/a.ts", "export const x = 1;\n");
  const dashBig = measure("dashboard/server.ts", longFn);
  const scriptBig = {
    file: "scripts/sw-big.sh",
    fileLines: 500,
    functions: [{ id: "scripts/sw-big.sh#huge", lines: 120 }],
  };
  const scoped = { src: [srcSmall], dashboard: [dashBig], scripts: [scriptBig] };
  const seeded = nextScopedBaseline(scoped, { files: {}, functions: {} });
  expect(seeded).toEqual({
    baseline: {
      files: {},
      functions: {},
      dashboardFiles: {},
      dashboardFunctions: { "dashboard/server.ts#big": 47 },
      scriptFiles: { "scripts/sw-big.sh": 500 },
      scriptFunctions: { "scripts/sw-big.sh#huge": 120 },
    },
  });
  if (!("baseline" in seeded)) throw new Error("expected baseline");
  expect(checkScopedBudgets(scoped, seeded.baseline)).toEqual([]);
  // Growing a baselined script function fails both check and nextScopedBaseline
  const grown = {
    ...scoped,
    scripts: [
      {
        file: "scripts/sw-big.sh",
        fileLines: 500,
        functions: [{ id: "scripts/sw-big.sh#huge", lines: 121 }],
      },
    ],
  };
  expect(checkScopedBudgets(grown, seeded.baseline)).toEqual([
    "scripts/sw-big.sh#huge grew to 121 lines (baseline 120). Baselined code may only shrink.",
  ]);
  expect(nextScopedBaseline(grown, seeded.baseline)).toEqual({
    errors: ["refusing to raise baseline scripts/sw-big.sh#huge from 120 to 121"],
  });
});
