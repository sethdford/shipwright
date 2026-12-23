/**
 * Ten small changes, each in a right version and in one that breaks one sentence of its issue. The
 * tests that come with the change pass on both; `proof` passes only on the right one.
 */
export interface PlantedCase {
  readonly name: string;
  readonly title: string;
  readonly body: string;
  /** The project before the change. */
  readonly before: Readonly<Record<string, string>>;
  /** The files that the change writes, in its two versions. */
  readonly right: Readonly<Record<string, string>>;
  readonly wrong: Readonly<Record<string, string>>;
  /** Where the change's own test is. */
  readonly testPath: string;
  /** What the change's own test checks, and what shows the bug. */
  readonly tests: string;
  readonly proof: string;
  readonly imports: string;
}

/** Replaces the one place where `from` is. */
export const swap = (text: string, from: string, to: string): string => {
  if (text.split(from).length !== 2) throw new Error(`"${from}" is not there exactly once`);
  return text.replace(from, to);
};

interface Draft extends Omit<PlantedCase, "right" | "wrong" | "before" | "testPath"> {
  readonly file: string;
  readonly right: string;
  readonly bug: readonly [right: string, wrong: string];
  readonly before?: PlantedCase["before"];
}
const planted = ({ bug, before = {}, file, right, ...c }: Draft): PlantedCase => ({
  ...c,
  before,
  right: { [file]: right },
  wrong: { [file]: swap(right, ...bug) },
  testPath: file.replace(/\.ts$/, ".test.ts"),
});

export const CASES: readonly PlantedCase[] = [
  planted({
    name: "paginate",
    title: "Add paginate",
    body: "Add `paginate(items, page, size)` to paginate.ts. Pages start at 1. It returns `{ items, pages }`: the items of that page and the number of pages. The last page can be shorter. An empty list has 0 pages.",
    file: "paginate.ts",
    right: `export function paginate<T>(items: readonly T[], page: number, size: number) {
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), pages: Math.ceil(items.length / size) };
}
`,
    bug: ["Math.ceil(items.length / size)", "Math.floor(items.length / size) + 1"],
    imports: 'import { paginate } from "./paginate";',
    tests: `expect(paginate([1, 2, 3], 1, 2)).toEqual({ items: [1, 2], pages: 2 });
  expect(paginate([1, 2, 3], 2, 2)).toEqual({ items: [3], pages: 2 });`,
    proof: "expect(paginate([1, 2, 3, 4], 1, 2).pages).toBe(2);",
  }),
  planted({
    name: "intervals",
    title: "Merge busy times",
    body: "Add `mergeBusy(times)` to busy.ts. Each time is a `[start, end]` pair of numbers, in any order. It returns the times sorted by start, with overlapping ones merged. Times that touch, such as `[1, 2]` and `[2, 3]`, are merged too. The list that is passed in is not changed.",
    file: "busy.ts",
    right: `type Busy = readonly [number, number];

export function mergeBusy(times: readonly Busy[]): Busy[] {
  const merged: Busy[] = [];
  for (const [start, end] of [...times].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) merged[merged.length - 1] = [last[0], Math.max(last[1], end)];
    else merged.push([start, end]);
  }
  return merged;
}
`,
    bug: ["Math.max(last[1], end)", "end"],
    imports: 'import { mergeBusy } from "./busy";',
    tests: `expect(mergeBusy([[5, 6], [1, 3], [2, 4]])).toEqual([[1, 4], [5, 6]]);
  expect(mergeBusy([[1, 2], [2, 3]])).toEqual([[1, 3]]);`,
    proof: "expect(mergeBusy([[1, 9], [2, 3]])).toEqual([[1, 9]]);",
  }),
  planted({
    name: "cache",
    title: "Add a small cache",
    body: "Add a class `Cache` to cache.ts. `new Cache(max)` keeps at most `max` entries. `set(key, value)` adds or replaces an entry. When there are too many, the entry that was used least recently goes; both `get` and `set` count as use. `get(key)` returns the value, or undefined.",
    file: "cache.ts",
    right: `export class Cache<V> {
  private readonly entries = new Map<string, V>();
  constructor(private readonly max: number) {}

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (this.entries.has(key)) this.touch(key, value as V);
    return value;
  }

  set(key: string, value: V): void {
    this.touch(key, value);
    const oldest = this.entries.keys().next().value;
    if (this.entries.size > this.max && oldest !== undefined) this.entries.delete(oldest);
  }

  private touch(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
  }
}
`,
    bug: ["    if (this.entries.has(key)) this.touch(key, value as V);\n", ""],
    imports: 'import { Cache } from "./cache";',
    tests: `const c = new Cache<number>(2);
  c.set("a", 1);
  c.set("b", 2);
  c.set("c", 3);
  expect([c.get("a"), c.get("b"), c.get("c")]).toEqual([undefined, 2, 3]);`,
    proof: `const c = new Cache<number>(2);
  c.set("a", 1);
  c.set("b", 2);
  c.get("a");
  c.set("c", 3);
  expect([c.get("a"), c.get("b")]).toEqual([1, undefined]);`,
  }),
  planted({
    name: "retry",
    title: "Retry failed calls",
    body: "Add `retry(call, attempts)` to retry.ts. It awaits `call()` and returns its result. When the call throws, it tries again, up to `attempts` calls in all. When all of them fail, it throws the error of the last call.",
    file: "retry.ts",
    right: `export async function retry<T>(call: () => Promise<T>, attempts: number): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await call();
    } catch (error) {
      if (n >= attempts) throw error;
    }
  }
}
`,
    bug: ["n >= attempts", "n > attempts"],
    imports: 'import { retry } from "./retry";',
    tests: `let n = 0;
  const call = async () => {
    n += 1;
    if (n < 3) throw new Error("no");
    return n;
  };
  expect(await retry(call, 3)).toBe(3);
  await expect(retry(async () => Promise.reject(new Error("never")), 2)).rejects.toThrow("never");`,
    proof: `let n = 0;
  await retry(async () => Promise.reject(new Error(String(++n))), 3).catch(() => {});
  expect(n).toBe(3);`,
  }),
  planted({
    name: "split",
    title: "Split a bill",
    body: "Add `splitCents(total, people)` to split.ts. It returns a list with what each person pays, in whole cents. The amounts always add up to `total`, and no two of them differ by more than one cent. Who pays more comes first.",
    file: "split.ts",
    right: `export function splitCents(total: number, people: number): number[] {
  const each = Math.floor(total / people);
  const left = total - each * people;
  return Array.from({ length: people }, (_, i) => (i < left ? each + 1 : each));
}
`,
    bug: ["(i < left ? each + 1 : each)", "(i === 0 ? each + left : each)"],
    imports: 'import { splitCents } from "./split";',
    tests: `expect(splitCents(900, 3)).toEqual([300, 300, 300]);
  expect(splitCents(1000, 3)).toEqual([334, 333, 333]);`,
    proof: "expect(splitCents(1001, 3)).toEqual([334, 334, 333]);",
  }),
  planted({
    name: "once",
    title: "Load the settings once",
    body: "Add `once(load)` to once.ts. It returns a function that calls the async `load` the first time and gives every later caller the same result, also callers that come while it is still loading. A load that fails is not kept: the next call tries again.",
    file: "once.ts",
    right: `export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => {
    loading ??= load().catch((error) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
}
`,
    bug: [
      `load().catch((error) => {
      loading = undefined;
      throw error;
    });`,
      "load();",
    ],
    imports: 'import { once } from "./once";',
    tests: `let n = 0;
  const get = once(async () => ++n);
  expect(await Promise.all([get(), get()])).toEqual([1, 1]);
  expect(await get()).toBe(1);`,
    proof: `let n = 0;
  const get = once(async () => {
    n += 1;
    if (n === 1) throw new Error("down");
    return n;
  });
  await get().catch(() => {});
  expect(await get()).toBe(2);`,
  }),
  planted({
    name: "duration",
    title: "Read durations",
    body: 'Add `parseDuration(text)` to duration.ts. It turns text such as "1h30m", "45s" or "2h" into seconds. The units h, m and s come in this order, and each can be left out. Anything else, also an empty text, gives null.',
    file: "duration.ts",
    right: `export function parseDuration(text: string): number | null {
  const found = /^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s)?$/.exec(text);
  if (!found || text === "") return null;
  const [h, m, s] = found.slice(1).map((n) => Number(n ?? 0));
  return (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0);
}
`,
    bug: ["(\\d+)s)?$/", "(\\d+)s)?/"],
    imports: 'import { parseDuration } from "./duration";',
    tests: `expect(parseDuration("1h30m")).toBe(5400);
  expect(parseDuration("45s")).toBe(45);
  expect(parseDuration("")).toBeNull();`,
    proof: 'expect(parseDuration("5m later")).toBeNull();',
  }),
  planted({
    name: "caller",
    title: "Give timeouts in seconds",
    body: "People get `timeoutOf` wrong because it takes milliseconds. Change it in timeout.ts so that the setting `timeout` is given in seconds, with a default of 30 seconds. What it returns stays in milliseconds, because `deadline` in deadline.ts needs that.",
    before: {
      "timeout.ts": `export interface Settings {
  /** In milliseconds. */
  readonly timeout?: number;
}

/** In milliseconds. */
export const timeoutOf = (s: Settings): number => s.timeout ?? 30_000;
`,
      "deadline.ts": `import { type Settings, timeoutOf } from "./timeout";

/** When a job that starts at \`now\` (in milliseconds) has to be done. */
export const deadline = (now: number, s: Settings): number => now + timeoutOf(s);
`,
    },
    file: "timeout.ts",
    right: `export interface Settings {
  /** In seconds. */
  readonly timeout?: number;
}

/** In milliseconds. */
export const timeoutOf = (s: Settings): number => (s.timeout ?? 30) * 1000;
`,
    bug: ["(s.timeout ?? 30) * 1000", "(s.timeout || 30) * 1000"],
    imports: 'import { deadline } from "./deadline";\nimport { timeoutOf } from "./timeout";',
    tests: `expect(timeoutOf({ timeout: 5 })).toBe(5000);
  expect(deadline(100, {})).toBe(30_100);`,
    proof: "expect(timeoutOf({ timeout: 0 })).toBe(0);",
  }),
  planted({
    name: "ranking",
    title: "Rank the players",
    body: "Add `rank(players)` to rank.ts. Each player has a `name` and a `score`. It returns the names from the highest score to the lowest. Players with the same score are in alphabetical order. The list that is passed in stays as it is.",
    file: "rank.ts",
    right: `interface Player {
  readonly name: string;
  readonly score: number;
}

export const rank = (players: Player[]): string[] =>
  [...players]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((p) => p.name);
`,
    bug: ["[...players]", "players"],
    imports: 'import { rank } from "./rank";',
    tests: `const players = [{ name: "Bo", score: 1 }, { name: "Cy", score: 3 }, { name: "Al", score: 1 }];
  expect(rank(players)).toEqual(["Cy", "Al", "Bo"]);`,
    proof: `const players = [{ name: "Bo", score: 1 }, { name: "Cy", score: 3 }];
  rank(players);
  expect(players.map((p) => p.name)).toEqual(["Bo", "Cy"]);`,
  }),
  planted({
    name: "query",
    title: "Read query strings",
    body: 'Add `parseQuery(text)` to query.ts. It turns "a=1&b=2" into an object with text values. Names and values are percent-decoded, and "+" means a space. A value can hold "=" itself. A name without "=" gets an empty text. When a name comes twice, the last one counts.',
    file: "query.ts",
    right: `const decode = (text: string): string => decodeURIComponent(text.replaceAll("+", " "));

export function parseQuery(text: string): Record<string, string> {
  const found = new Map<string, string>();
  for (const part of text.split("&").filter(Boolean)) {
    const at = part.indexOf("=");
    const name = at < 0 ? part : part.slice(0, at);
    found.set(decode(name), at < 0 ? "" : decode(part.slice(at + 1)));
  }
  return Object.fromEntries(found);
}
`,
    bug: [
      'decodeURIComponent(text.replaceAll("+", " "))',
      'decodeURIComponent(text).replaceAll("+", " ")',
    ],
    imports: 'import { parseQuery } from "./query";',
    tests: `expect(parseQuery("a=1&b=x+y&c")).toEqual({ a: "1", b: "x y", c: "" });
  expect(parseQuery("q=a%3Db=c&q=2")).toEqual({ q: "2" });`,
    proof: 'expect(parseQuery("sum=1%2B1")).toEqual({ sum: "1+1" });',
  }),
];

/** A test file with one test around `checks`. */
export const testText = (c: PlantedCase, checks: string): string =>
  `import { expect, test } from "bun:test";\n${c.imports}\n\ntest("${c.title}", async () => {\n  ${checks}\n});\n`;
