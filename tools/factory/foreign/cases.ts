/**
 * Real fixes from projects that Shipwright has never seen. Each case starts one commit before the
 * fix, with no history, and has the issue as a person would write it. The project's own tests for
 * the fix stay hidden, and judge the result.
 */
export interface ForeignCase {
  readonly name: string;
  readonly repo: string;
  /** The commit that fixed it upstream; the project starts at its parent. */
  readonly fix: string;
  /** Where the issue can be read, when it is not only the commit. */
  readonly url?: string;
  readonly title: string;
  readonly body: string;
  /** Files of the fix that hold its tests: put over the result before the hidden run. */
  readonly tests: readonly string[];
  /** What its developer once ran after cloning it. */
  readonly setup: readonly (readonly string[])[];
  /** Runs the hidden tests, with the project's own tools. */
  readonly judge: readonly string[];
}

export const CASES: readonly ForeignCase[] = [
  {
    name: "attrs-names",
    repo: "python-attrs/attrs",
    fix: "677ed4001c84f77c2ebc6ac36445334a8bb23ea6",
    title: "Invalid field names give a confusing SyntaxError",
    body: `\`attrs.make_class("C", ["first-name"])\` and a class with a field \`_1\` fail with a bare \`SyntaxError\` from the generated code. Nothing in it says which field is wrong.

Please check the names when the class is defined, and raise a new \`attrs.exceptions.IllegalFieldNameError\` (a \`ValueError\`, also available as \`attr.exceptions.IllegalFieldNameError\`).

The messages, where the reason is one of "is not a valid Python identifier", "is a Python keyword" or "is reserved by Python" (for \`__debug__\`):

- A bad field name: \`The field name 'first-name' in 'C' is not a valid Python identifier.\` A valid alias does not make a bad field name acceptable. A name that is not a string, such as \`42\`, is not a valid identifier. The message shows the value as Python's repr does, so \`The field name 42 in 'C' ...\` has no quotes around 42. The same goes for an alias.
- A bad alias: \`The alias 'for' for field 'x' in 'C' is a Python keyword.\`
- When the bad alias is the default one, made by removing the leading underscores, the message goes on with how to repair it: \`The alias '1' for field '_1' in 'C' is not a valid Python identifier. Use field(alias='_1') to keep the leading underscores.\`

An empty alias given by hand is a bad alias. The alias of a field with \`init=False\` is never used, so it is not checked. A \`field_transformer\` can still repair an alias, so check what it returns. Soft keywords such as \`match\` are fine.`,
    tests: ["tests/test_make.py"],
    setup: [["uv", "sync", "--frozen"]],
    judge: ["uv", "run", "--frozen", "pytest", "-q", "-p", "no:xdist", "tests/test_make.py"],
  },
  {
    name: "express-etag",
    repo: "expressjs/express",
    fix: "9a34acf03cb818ff3f8bc40e44176e277a25cbb9",
    title: "res.send() sends no ETag when Transfer-Encoding is set",
    body: `When a handler sets \`Transfer-Encoding\` before it calls \`res.send('hello')\`, the response has no \`ETag\` header any more. It used to have one before \`Content-Length\` was left out for such responses.

\`Content-Length\` must stay out of a response with \`Transfer-Encoding\`, but the \`ETag\` should be the same as for a response without that header.`,
    tests: ["test/res.send.js"],
    setup: [["npm", "install", "--no-audit", "--no-fund"]],
    judge: ["npx", "mocha", "--require", "test/support/env", "--check-leaks", "test/res.send.js"],
  },
  {
    name: "fd-types",
    repo: "sharkdp/fd",
    fix: "2c9a0c99d51b76ec0ecc8df6fdb37d11b98dd0d4",
    title: "--type executable drops the other types that were asked for",
    body: `Several \`--type\` options are documented to add up: \`--type file --type symlink\` lists files and symlinks. That does not work with \`executable\` and \`empty\`.

\`fd --type executable --type symlink\` should list the executable files and all symlinks. It leaves out every symlink that is not executable, for example a broken one. \`fd --type empty --type symlink\` leaves out symlinks in the same way.

\`executable\` should only narrow down regular files, and \`empty\` only files and directories.`,
    tests: ["tests/tests.rs"],
    setup: [["cargo", "fetch"]],
    judge: ["cargo", "test", "--test", "tests", "test_type"],
  },
  {
    name: "cli-suggest",
    repo: "urfave/cli",
    fix: "39edc2e8b0327e719089f357bb54cd6faf7fe61a",
    title: "Suggest on the root command has no effect in subcommands",
    body: `With \`Suggest: true\` on the root command, \`app --fetc\` answers \`Did you mean "--fetch"?\`. For a mistyped flag or subcommand below a subcommand there is no suggestion, unless \`Suggest\` is also set on that subcommand.

I expect the setting to hold for the whole tree: \`app remote add --fetc\` should suggest \`--fetch\`, and \`app remote ad\` should fail with \`No help topic for 'ad'. Did you mean "add"?\`. Without \`Suggest\` anywhere, nothing should be suggested.`,
    tests: ["suggestions_test.go"],
    setup: [["go", "mod", "download"]],
    judge: ["go", "test", "-count=1", "-run", "Suggest", "."],
  },
];
