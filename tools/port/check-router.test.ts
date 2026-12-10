import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatProgressSummary,
  progressFileProblems,
  registryProblems,
  routerProblems,
} from "./check-router";
import type { ProgressEntry } from "./progress";

const entry = (command: string, status: ProgressEntry["status"]): ProgressEntry => ({
  command,
  aliases: [],
  script: `sw-${command}.sh`,
  context: "platform",
  parity: null,
  status,
});

const router = `hello)\n  exec bun "$SCRIPT_DIR/../src/cli.ts" hello "$@"\n;;`;

test("a TS-routed command must be parity-green or later", () => {
  expect(routerProblems(router, [entry("hello", "porting")])).toEqual([
    "hello is routed to TypeScript but its progress status is 'porting' (needs parity-green).",
  ]);
  expect(routerProblems(router, [entry("hello", "parity-green")])).toEqual([]);
});

test("a TS-routed command with no progress entry is a problem", () => {
  expect(routerProblems(router, [])).toEqual([
    "hello is routed to TypeScript but has no progress entry.",
  ]);
});

test("a bash-only router has no problems", () => {
  expect(routerProblems(`hello) exec "$SCRIPT_DIR/sw-hello.sh" "$@" ;;`, [])).toEqual([]);
});

test("the run_ts helper form counts as a TypeScript route", () => {
  const helperRouter = `hello) run_ts hello "$@" ;;`;
  expect(routerProblems(helperRouter, [entry("hello", "porting")])).toEqual([
    "hello is routed to TypeScript but its progress status is 'porting' (needs parity-green).",
  ]);
  expect(routerProblems(helperRouter, [entry("hello", "parity-green")])).toEqual([]);
  expect(routerProblems(helperRouter, [])).toEqual([
    "hello is routed to TypeScript but has no progress entry.",
  ]);
});

test("the run_ts function definition is not mistaken for a route", () => {
  expect(routerProblems(`run_ts() { exec bun "$SCRIPT_DIR/../src/cli.ts" "$@"; }`, [])).toEqual([]);
});

test.each([
  ["run_ts with a double-quoted name", `hello) run_ts "hello" "$@" ;;`],
  ["run_ts with a single-quoted name", `hello) run_ts 'hello' "$@" ;;`],
  [
    "inline bun with a braced SCRIPT_DIR",
    `hello) exec bun "\${SCRIPT_DIR}/../src/cli.ts" hello "$@" ;;`,
  ],
  [
    "inline bun with unquoted $SCRIPT_DIR",
    `hello) exec bun $SCRIPT_DIR/../src/cli.ts hello "$@" ;;`,
  ],
  ["inline bun with a quoted name", `hello) exec bun "$SCRIPT_DIR/../src/cli.ts" "hello" "$@" ;;`],
])("%s counts as a TypeScript route", (_label, line) => {
  expect(routerProblems(line, [entry("hello", "porting")])).toEqual([
    "hello is routed to TypeScript but its progress status is 'porting' (needs parity-green).",
  ]);
  expect(routerProblems(line, [entry("hello", "parity-green")])).toEqual([]);
});

test.each([
  ["a variable command name", `*) run_ts "$cmd" "$@" ;;`],
  ["a bare run_ts call", `x) run_ts ;;`],
  [
    "an inline route with a variable name",
    `*) exec bun "$SCRIPT_DIR/../src/cli.ts" "$cmd" "$@" ;;`,
  ],
  ["a cli.ts path in another form", `x) exec bun ./src/cli.ts hello ;;`],
])("fails closed on %s", (_label, line) => {
  const problems = routerProblems(line, []);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toStartWith("line 1: cannot parse the TypeScript route in: ");
});

test("comments and the run_ts definition body are not routes", () => {
  const router = [
    "# run_ts hello routes to src/cli.ts",
    "run_ts() {",
    "    command -v bun >/dev/null 2>&1 || {",
    `        echo "needs bun" >&2`,
    "    }",
    `    exec bun "$SCRIPT_DIR/../src/cli.ts" "$@"`,
    "}",
    `  # hello) run_ts "$x" ;;`,
  ].join("\n");
  expect(routerProblems(router, [])).toEqual([]);
});

test("a route after the run_ts definition is still checked", () => {
  const router = [
    "run_ts() {",
    `    exec bun "$SCRIPT_DIR/../src/cli.ts" "$@"`,
    "}",
    `hello) run_ts hello "$@" ;;`,
  ].join("\n");
  expect(routerProblems(router, [])).toEqual([
    "hello is routed to TypeScript but has no progress entry.",
  ]);
});

test("ts-native entries are ready to route", () => {
  const native: ProgressEntry = {
    command: "steward",
    aliases: [],
    script: "ts-native",
    context: "delivery",
    parity: null,
    status: "ts-native",
  };
  expect(routerProblems(`steward) run_ts steward "$@" ;;`, [native])).toEqual([]);
});

test("progressFileProblems flags status and file mismatches", () => {
  const root = mkdtempSync(join(tmpdir(), "sw-port-check-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/sw-hello.sh"), "#!/usr/bin/env bash\necho hi\n");
    writeFileSync(join(root, "scripts/sw-hello-test.sh"), "#!/usr/bin/env bash\n");
    writeFileSync(join(root, "scripts/sw-still-here.sh"), "#!/usr/bin/env bash\n");

    const ok: ProgressEntry[] = [
      { ...entry("hello", "parity-green"), parity: "scripts/sw-hello-test.sh" },
      { ...entry("gone", "bash-deleted"), script: "sw-gone.sh" },
      { ...entry("steward", "ts-native"), script: "ts-native" },
    ];
    expect(progressFileProblems(ok, root)).toEqual([]);

    const bad: ProgressEntry[] = [
      entry("missing", "parity-green"),
      entry("still-here", "bash-deleted"),
      { ...entry("bad-native", "ts-native"), script: "sw-bad-native.sh" },
      { ...entry("native-parity", "ts-native"), script: "ts-native", parity: "scripts/x.sh" },
      { ...entry("sentinel-bash", "parity-green"), script: "ts-native" },
      { ...entry("hello", "parity-green"), parity: "scripts/sw-missing-test.sh" },
    ];
    expect(progressFileProblems(bad, root)).toEqual([
      "missing: status is 'parity-green' but scripts/sw-missing.sh is missing.",
      "still-here: status is 'bash-deleted' but scripts/sw-still-here.sh still exists.",
      "bad-native: status is 'ts-native' but script is 'sw-bad-native.sh'.",
      "native-parity: status is 'ts-native' but parity is 'scripts/x.sh'.",
      "sentinel-bash: script is 'ts-native' but status is 'parity-green'.",
      "hello: parity suite 'scripts/sw-missing-test.sh' is missing.",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registryProblems flags TS commands missing from progress.json or scripts/sw", () => {
  const native: ProgressEntry = {
    command: "steward",
    aliases: [],
    script: "ts-native",
    context: "delivery",
    parity: null,
    status: "ts-native",
  };
  expect(registryProblems(`steward) run_ts steward "$@" ;;`, [native], ["steward"])).toEqual([]);
  expect(registryProblems(`steward) run_ts steward "$@" ;;`, [native], ["steward", "env"])).toEqual(
    [
      "env is registered in src/cli/commands but missing from progress.json.",
      "env is registered in src/cli/commands but not routed in scripts/sw.",
    ],
  );
});

test("formatProgressSummary separates ported bash commands, LOC and ts-native commands", () => {
  const root = mkdtempSync(join(tmpdir(), "sw-port-summary-"));
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/sw-hello.sh"), "a\nb\nc\n");
    writeFileSync(join(root, "scripts/sw-loop.sh"), "1\n2\n3\n4\n5\n");
    const progress: ProgressEntry[] = [
      entry("hello", "parity-green"),
      entry("loop", "bash"),
      { ...entry("env", "ts-native"), script: "ts-native" },
    ];
    expect(formatProgressSummary(progress, root)).toBe(
      "port:check ok — 1/2 bash commands ported (1 parity-green, 0 bash-deleted, 1 bash), 1 ts-native; ported bash LOC: 3, remaining bash command LOC: 5",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
