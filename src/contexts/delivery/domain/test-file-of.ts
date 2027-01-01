/** Behind the name of a test that failed in the whole suite only: a person should still see it. */
export const PASSES_ALONE = "(failed in the suite, passes by itself)";

/** What is said about failed tests that do not block a change. */
export const notByThisChange = (tests: readonly string[]): string =>
  tests.some((t) => t.endsWith(PASSES_ALONE))
    ? "failed on the base branch too, or passed by itself"
    : "already failed on the base branch";

/** The file of a failed test, from the name that its runner printed; null when that is not certain. */

const only = (found: readonly string[]): string | null =>
  found.length === 1 ? (found[0] ?? null) : null;

const endingWith = (tracked: readonly string[], end: string): string | null =>
  only(tracked.filter((p) => p === end || p.endsWith(`/${end}`)));

/** `org.x.ATest.adds`: a package of small words, a class, perhaps a nested one, and the method. */
function javaClassOf(name: string): string | null {
  const parts = name.split(/[.$]/);
  const at = parts.findIndex((part) => /^[A-Z]/.test(part));
  const folders = parts.slice(0, Math.max(at, 0));
  if (folders.length === 0 || !folders.every((part) => /^[a-z_]\w*$/.test(part))) return null;
  return parts.slice(0, at + 1).join("/");
}

const RAN_BY_TURBO = /:[\w.-]+\]$/;

/**
 * Two files with the same end are no answer: running the wrong one would prove nothing. A test that Turborepo
 * ran has its task at the end of its name, and no command for one file fits a whole monorepo.
 */
export function testFileOf(name: string, tracked: readonly string[]): string | null {
  if (RAN_BY_TURBO.test(name)) return null;
  const java = javaClassOf(name);
  if (java) return endingWith(tracked, `${java}.java`) ?? endingWith(tracked, `${java}.kt`);
  const file = name.split(/::| > /, 1)[0] ?? "";
  return file !== name && file.includes(".") ? endingWith(tracked, file) : null;
}
