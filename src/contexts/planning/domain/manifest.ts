import { z } from "zod";
import { testPathProblem } from "./test-path";

/**
 * The acceptance contract for one issue: numbered criteria and the new test files that
 * check them. Each criterion is covered by at least one test, and each test names (in its
 * source, normally in the test title) every criterion it claims, so a failure points back
 * to a sentence of the issue.
 */
export interface Criterion {
  readonly id: string;
  readonly text: string;
}

export interface AcceptanceTest {
  readonly path: string;
  readonly criteria: readonly string[];
}

export type AcceptanceManifest =
  | {
      readonly kind: "tests";
      readonly criteria: readonly Criterion[];
      readonly tests: readonly AcceptanceTest[];
      /** Runner argv the test writer proposed, with {file}; used only when nothing better is known. */
      readonly run?: readonly string[];
    }
  | { readonly kind: "not_testable"; readonly reason: string };

export const MANIFEST_LIMITS = { criteria: 20, tests: 20, fileBytes: 100_000, reason: 500 };

const id = z.string().regex(/^AC-\d{1,3}$/);
const raw = z.strictObject({
  criteria: z
    .array(z.strictObject({ id, text: z.string().trim().min(1).max(500) }))
    .max(MANIFEST_LIMITS.criteria)
    .optional(),
  tests: z
    .array(z.strictObject({ path: z.string(), criteria: z.array(id).min(1).max(20) }))
    .max(MANIFEST_LIMITS.tests)
    .optional(),
  run: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
  not_testable: z.string().trim().min(1).max(MANIFEST_LIMITS.reason).optional(),
});

export type ManifestResult =
  | { readonly ok: true; readonly manifest: AcceptanceManifest }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Parses and checks a manifest. Every problem is listed, so the writer can fix them in one retry. */
export function parseManifest(json: string): ManifestResult {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, problems: ["acceptance.json is not valid JSON"] };
  }
  const parsed = raw.safeParse(value);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join(".") || "manifest"}: ${i.message}`,
    );
    return { ok: false, problems };
  }
  const m = parsed.data;
  if (m.not_testable !== undefined) {
    if ((m.tests?.length ?? 0) > 0) {
      return {
        ok: false,
        problems: ["not_testable and tests are exclusive: give one or the other"],
      };
    }
    return { ok: true, manifest: { kind: "not_testable", reason: m.not_testable } };
  }
  const criteria = m.criteria ?? [];
  const tests = m.tests ?? [];
  const problems = contractProblems(criteria, tests);
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    manifest: { kind: "tests", criteria, tests, ...(m.run ? { run: m.run } : {}) },
  };
}

/** Each value from its second appearance on. */
function repeated(values: readonly string[]): readonly string[] {
  return values.filter((value, at) => values.indexOf(value) < at);
}

function testProblems(t: AcceptanceTest, ids: ReadonlySet<string>): string[] {
  const problem = testPathProblem(t.path);
  const unknown = t.criteria.filter((c) => !ids.has(c));
  return [
    ...(problem ? [`tests: ${t.path} cannot hold an acceptance test (${problem})`] : []),
    ...unknown.map((c) => `tests: ${t.path} names unknown criterion ${c}`),
  ];
}

function contractProblems(
  criteria: readonly Criterion[],
  tests: readonly AcceptanceTest[],
): string[] {
  const ids = new Set(criteria.map((c) => c.id));
  const covered = new Set(tests.flatMap((t) => t.criteria));
  const without = [...ids].filter((c) => !covered.has(c));
  return [
    ...(criteria.length === 0 ? ["criteria: at least one acceptance criterion is required"] : []),
    ...(tests.length === 0 ? ["tests: at least one test file is required"] : []),
    ...repeated(criteria.map((c) => c.id)).map((id) => `criteria: ${id} is listed twice`),
    ...tests.flatMap((t) => testProblems(t, ids)),
    ...repeated(tests.map((t) => t.path)).map((path) => `tests: ${path} is listed twice`),
    ...without.map((c) => `criteria: ${c} has no test`),
  ];
}

/**
 * Whether a text names a criterion: `AC-2`, or as the name of a function, where no hyphen can stand:
 * `TestAC2Suggest` in Go, `test_ac_2_suggest` in Rust and Python.
 */
export function namesCriterion(text: string, criterion: string): boolean {
  const n = criterion.replace(/^AC-/, "");
  return new RegExp(`(?<![A-Z])AC[-_]?${n}(?!\\d)|(?<![A-Za-z])ac[-_]?${n}(?!\\d)`).test(text);
}

/**
 * Traceability: each test file must mention every criterion it claims (for example in a test
 * title like "AC-2: rejects an expired token"). Returns the missing pairs.
 */
export function untracedCriteria(test: AcceptanceTest, content: string): readonly string[] {
  return test.criteria.filter((c) => !namesCriterion(content, c));
}
