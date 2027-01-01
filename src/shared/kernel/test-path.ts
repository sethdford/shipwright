/** Which files are tests, by name, in the languages that Shipwright meets. */
const TEST_FILE = [
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(py|go|rb|exs)$/i,
  /_spec\.rb$/i,
  /Tests?\.(java|kt|cs|swift)$/,
  /-test\.sh$/,
  /(^|\/|_)tests?\.rs$/,
];
const TEST_FOLDER = /(^|\/)(tests?|__tests__|spec|specs)\//i;
const TEST_IN_SOME_LANGUAGE = /[._-](test|spec)\.(?!(json|ya?ml|toml|md|txt)$)[a-z0-9]+$/i;

/** A test by the name of the file itself, in a convention that Shipwright knows. */
export const isTestFile = (path: string): boolean => TEST_FILE.some((re) => re.test(path));

/** A test by a known convention, or any file in a folder of tests, such as a fixture. */
export const isTestPath = (path: string): boolean => TEST_FOLDER.test(path) || isTestFile(path);

/**
 * True when the file's own name says "test", also in a language that has no convention here. For
 * the guards that protect tests: a doubtful name counts as a test there, and nowhere else.
 */
export const mayBeTestFile = (path: string): boolean =>
  isTestFile(path) || TEST_IN_SOME_LANGUAGE.test(path);
