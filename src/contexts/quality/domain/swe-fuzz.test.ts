import { describe, expect, test } from "bun:test";
import { generateFuzzCorpus, literalsIn, shrinkFailingInput } from "./fuzz-corpus";
import { emitFuzzRegressionTest, runCrashFuzz, runDifferentialFuzz } from "./swe-fuzz";

const text = (f: (s: string) => unknown) => (input: unknown) => f(String(input));

describe("looking for crashes", () => {
  test("finds each bug once and cuts its input down", async () => {
    const report = await runCrashFuzz("parse", text(decodeURIComponent), { iterations: 200 });
    expect(report).toMatchObject({ verdict: "CRASH_FOUND", uniqueCrashes: 1 });
    expect(report.findings[0]?.minimizedInput).toBe("%");
    expect(report.findings[0]?.error).toStartWith("URIError");
  });

  test("takes an error that the code throws itself for an answer", async () => {
    const strict = text((s) => {
      if (s.length > 3) throw new Error("too long");
      return s;
    });
    expect((await runCrashFuzz("strict", strict)).verdict).toBe("PASS");
  });

  test("waits for async functions, and gives numbers and JSON as such", async () => {
    const seen = new Set<string>();
    const later = async (input: unknown) => {
      seen.add(typeof input);
      await Promise.resolve();
      if (typeof input === "number" && input < 0) return new Array(input);
      return (input as { input: string }).input;
    };
    const numbers = await runCrashFuzz("later", later, { kind: "number" });
    expect(numbers.findings.map((f) => f.error.split(":")[0])).toEqual(["RangeError"]);
    expect((await runCrashFuzz("later", later, { kind: "json" })).verdict).toBe("PASS");
    expect(seen).toContain("object");
    expect(seen).not.toContain("string");
  });
});

describe("comparing two versions", () => {
  test("passes one that answers the same, and shows the shortest input that differs", async () => {
    const before = text((s) => s.length);
    const same = text((s) => s.split("").length);
    const worse = text((s) => (s.includes("\0") ? -1 : s.length));
    expect((await runDifferentialFuzz("len", before, same)).verdict).toBe("PASS");
    const bad = await runDifferentialFuzz("len", before, worse);
    expect(bad.findings).toHaveLength(1);
    expect(bad.findings[0]).toMatchObject({
      kind: "divergence",
      minimizedInput: "\0",
      error: "before: 1, now: -1",
    });
  });

  test("counts another error as another answer", async () => {
    const throwing = (message: string) => () => {
      throw new Error(message);
    };
    const report = await runDifferentialFuzz("f", throwing("no"), throwing("never"));
    expect(report.findings[0]?.error).toBe("before: throws Error: no, now: throws Error: never");
  });

  test("blames nobody for an old version that does not agree with itself", async () => {
    let calls = 0;
    const report = await runDifferentialFuzz(
      "f",
      () => ++calls,
      () => 0,
    );
    expect(report.verdict).toBe("PASS");
  });

  test("keeps a function that changes its input from changing the other's", async () => {
    const taking = (input: unknown) => {
      const o = input as { input?: string };
      const { input: word } = o;
      delete o.input;
      return word;
    };
    expect((await runDifferentialFuzz("f", taking, taking, { kind: "json" })).verdict).toBe("PASS");
  });
});

describe("the inputs", () => {
  test("are the same for the same seed", () => {
    expect(generateFuzzCorpus("string", 60, 7)).toEqual(generateFuzzCorpus("string", 60, 7));
    expect(generateFuzzCorpus("string", 60, 7)).not.toEqual(generateFuzzCorpus("string", 60, 8));
  });

  test("reach a branch that only the code's own words open", async () => {
    const code = 'if (id === "root-user") names.missing.x; if (n > 90) return 1.5;';
    const literals = literalsIn(code);
    expect(literals).toEqual(["root-user", "90", "89", "91", "1.5", "0.5", "2.5"]);
    const target = text((s) => {
      if (s === "root-user") throw new TypeError("missing is undefined");
    });
    expect((await runCrashFuzz("f", target)).verdict).toBe("PASS");
    const found = await runCrashFuzz("f", target, { literals });
    expect(found.findings[0]?.minimizedInput).toBe("root-user");
    expect(generateFuzzCorpus("number", 6, 1, literals)).toEqual(literals.slice(1));
  });

  test("are cut down to what matters", async () => {
    const boom = (s: string) => s.includes("BOOM");
    expect(await shrinkFailingInput("prefix---BOOM---suffix", boom)).toBe("BOOM");
  });
});

test("a finding becomes a test that runs the function on it", () => {
  const finding = {
    iteration: 1,
    seed: 42,
    kind: "crash",
    rawInput: "-0",
    minimizedInput: "-0",
    error: "RangeError: no",
    originalLength: 2,
    minimizedLength: 2,
  } as const;
  expect(emitFuzzRegressionTest("parse", finding)).toContain('await parse("-0");');
  expect(emitFuzzRegressionTest("parse", finding, "number")).toContain('parse(Number("-0"))');
  expect(emitFuzzRegressionTest("parse", finding, "json")).toContain('parse(JSON.parse("-0"))');
});
