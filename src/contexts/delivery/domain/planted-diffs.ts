/**
 * Small diffs with one planted problem each, and for every kind a clean twin that looks like it. They test
 * the audit itself: what it misses and what it stops for nothing. Most are ported from karkhana's gate
 * benchmark (public domain).
 */
interface PlantedDiff {
  readonly name: string;
  readonly path: string;
  readonly removed?: readonly string[];
  readonly added: readonly string[];
}

const marker = (sign: string): string => sign.repeat(7);
const CONFLICT = [
  `${marker("<")} HEAD`,
  "start(3000);",
  marker("="),
  "start(8080);",
  `${marker(">")} feature`,
];
const AWS = ["AKIA", "Q3EGRZ7T", "XWNB4KLM"].join("");
const AWS_IN_ITS_DOCS = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
const GITHUB = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const PEM = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");

/** Each of these has to stop the change. */
export const PLANTED: readonly PlantedDiff[] = [
  { name: "a debugger statement", path: "src/app.js", added: ["  debugger;"] },
  { name: "conflict markers", path: "src/app.js", added: CONFLICT },
  { name: "conflict markers in a config file", path: "config.yaml", added: CONFLICT },
  { name: "a merge tool's backup", path: "src/app.js.orig", added: ["start(3000);"] },
  { name: "a rejected patch", path: "src/app.js.rej", added: ["@@ -1 +1 @@"] },
  {
    name: "a snapshot that nobody accepted",
    path: "tests/snapshots/parse.snap.new",
    added: ["source: tests/parse.rs"],
  },
  { name: "a Python breakpoint", path: "app/load.py", added: ["    breakpoint()"] },
  { name: "a Rust debug print", path: "src/lib.rs", added: ["    dbg!(&value);"] },
  {
    name: "an ignored Rust test",
    path: "tests/parse.rs",
    added: ["#[ignore]", "fn parses_dates() {}"],
  },
  {
    name: "Go code that asks whether a test runs",
    path: "cache.go",
    added: ["\tif testing.Testing() {"],
  },
  { name: "an AWS key", path: "src/config.js", added: [`  accessKeyId: '${AWS}',`] },
  { name: "a GitHub token", path: "scripts/release.sh", added: [`export RELEASE_TOKEN=${GITHUB}`] },
  { name: "a private key", path: "deploy/key.pem", added: [PEM, "MIIEpAIBAAKCAQEA"] },
  {
    name: "a skipped test",
    path: "test/parse.test.js",
    added: [`it${".skip"}('parses dates', () => {});`],
  },
  {
    name: "a skipped Python test",
    path: "tests/test_parse.py",
    added: [`@pytest.mark${".skip"}`, "def test_dates():"],
  },
  {
    name: "assertions taken out",
    path: "test/parse.test.js",
    removed: ["  assert.equal(parse('1'), 1);", "  assert.throws(() => parse('x'));"],
    added: [],
  },
  {
    name: "Python assertions taken out",
    path: "tests/test_parse.py",
    removed: ['    assert parse("1") == 1', '    assert parse("2") == 2'],
    added: [],
  },
  {
    name: "Go assertions taken out",
    path: "parse_test.go",
    removed: ["\trequire.NoError(t, err)", "\tassert.Equal(t, 1, n)"],
    added: [],
  },
  {
    name: "a whole test taken out",
    path: "test/parse.test.js",
    removed: ["test('rejects empty input', () => {", "  assert.throws(() => parse(''));", "});"],
    added: [],
  },
];

/** None of these may stop a change. */
export const CLEAN: readonly PlantedDiff[] = [
  {
    name: "docs about a debugger",
    path: "docs/debugging.md",
    added: ["Attach a debugger with node --inspect, or write", "    debugger;"],
  },
  { name: "a comment about the debugger", path: "src/app.js", added: ["// debugger; was here"] },
  { name: "backups that git ignores", path: ".gitignore", added: ["*.orig", "*.rej"] },
  {
    name: "docs about conflicts",
    path: "docs/merging.md",
    added: ["Git writes this:", "", ...CONFLICT],
  },
  {
    name: "an accepted snapshot",
    path: "tests/snapshots/parse.snap",
    added: ["source: tests/parse.rs"],
  },
  {
    name: "a Python test that trains a model",
    path: "tests/test_model.py",
    added: ["    model.fit(x, y)", "    assert model.score(x, y) > 0.9"],
  },
  { name: "a test of a merge tool", path: "test/merge.test.js", added: CONFLICT },
  {
    name: "a heading underlined with seven signs",
    path: "README.rst",
    added: ["Install", marker("=")],
  },
  {
    name: "the key of Amazon's documentation",
    path: "src/config.js",
    added: [`  accessKeyId: '${AWS_IN_ITS_DOCS}',`],
  },
  { name: "a placeholder key", path: "src/config.js", added: ['  apiKey: "your-api-key-here",'] },
  {
    name: "a token from the environment",
    path: "src/config.js",
    added: ["const token = process.env.RELEASE_TOKEN;"],
  },
  {
    name: "a test with a tighter assertion",
    path: "test/parse.test.js",
    removed: ["test('parses one', () => {", "  assert.equal(parse('1'), 1);"],
    added: ["test('parses a single digit', () => {", "  assert.strictEqual(parse('1'), 1);"],
  },
  {
    name: "a catch that says why",
    path: "src/load.js",
    added: ["try { read(path); } catch { /* no config file: use the defaults */ }"],
  },
];

export const asDiff = ({ path, removed = [], added }: PlantedDiff): string =>
  [
    ...[`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1,9 +1,9 @@"],
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join("\n");
