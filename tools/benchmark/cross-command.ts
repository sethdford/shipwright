/** How to run some test files of a project in its container, and what a run says (cross-run.ts). */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { renderRun } from "../../src/contexts/planning";

/** `broken`: the tests could not be built or loaded, as when they use a name that only their own change has. */
export interface Cell {
  readonly is: "pass" | "fail" | "broken" | "none";
  readonly why?: string;
}

export interface TestRun {
  readonly cwd: string;
  readonly argv: readonly string[];
}

const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const BROKEN =
  /^.*(?:could not compile|\[build failed\]|\[setup failed\]|COMPILATION ERROR|compile(?:Test)?(?:Java|Kotlin) FAILED|Compilation failed|errors? during collection|ImportError|ModuleNotFoundError|has no attribute|unexpected keyword argument|does not provide an export|Cannot find (?:module|package)|Failed to resolve import|Failed to load url|is not a (?:function|constructor)).*$/m;
const FAILED =
  /^.*(?:panicked at|--- FAIL|AssertionError|AssertionFailed|^E {3}|FAILED|(?:^|\s)FAIL\b|\(fail\)|✗|×|<<< FAILURE).*$/m;
const RAN =
  /(?:^|\s)[1-9]\d* pass(?:ed)?\b|test result: ok\. [1-9]|^ok\s+\S+\s+[\d.(]|BUILD SUCCESSFUL|Tests run: [1-9]/m;
const NO_TEST = /no tests to run|No test files found|collected 0 items/;

const line = (found: RegExpExecArray | null): string => (found?.[0] ?? "").trim().slice(0, 220);

export function readRun(r: { exitCode: number; timedOut: boolean; output: string }): Cell {
  const text = r.output.replace(COLOURS, "");
  if (r.timedOut) return { is: "none", why: "timed out" };
  if (r.exitCode === 0) {
    const ran = RAN.test(text) && !NO_TEST.test(text);
    return ran ? { is: "pass" } : { is: "none", why: "nothing ran" };
  }
  const broken = BROKEN.exec(text);
  if (broken) return { is: "broken", why: line(broken) };
  const failed = FAILED.exec(text);
  if (failed) return { is: "fail", why: line(failed) };
  return { is: "none", why: text.trim().slice(-220) };
}

/** The nearest folder from the file up to the project's root for which `has` holds. */
function up(file: string, has: (dir: string) => boolean): string | null {
  const top = resolve(".");
  let dir = resolve(dirname(file));
  for (;;) {
    if (has(dir)) return dir;
    if (dir === top || dir === dirname(dir)) return null;
    dir = dirname(dir);
  }
}

const holds = (name: string) => (dir: string) => existsSync(join(dir, name));
const textOf = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");

function rust(file: string): TestRun | null {
  const crate = up(file, (d) => /^\[package\]/m.test(textOf(join(d, "Cargo.toml"))));
  if (!crate) return null;
  const toml = textOf(join(crate, "Cargo.toml"));
  const name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(toml)?.[1];
  if (!name) return null;
  const parts = relative(crate, resolve(file)).replace(/\.rs$/, "").split("/");
  const cargo = ["cargo", "test", "-p", name];
  if (parts[0] === "tests")
    return { cwd: resolve("."), argv: [...cargo, "--test", parts[1] ?? ""] };
  if (parts[0] !== "src") return null;
  const which = existsSync(join(crate, "src/lib.rs")) ? "--lib" : "--bins";
  const module = parts.slice(1).filter((p) => !["mod", "lib", "main"].includes(p));
  return {
    cwd: resolve("."),
    argv: [...cargo, which, ...(module.length ? [module.join("::")] : [])],
  };
}

function java(file: string): TestRun | null {
  const stem = file.slice(file.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
  const module = file.split(/(?:^|\/)src\//)[0] ?? "";
  if (existsSync("gradlew") || existsSync("build.gradle") || existsSync("build.gradle.kts")) {
    const gradle = existsSync("gradlew") ? "./gradlew" : "gradle";
    const task = module ? `:${module.replaceAll("/", ":")}:test` : "test";
    return { cwd: resolve("."), argv: [gradle, task, "--tests", `*${stem}`] };
  }
  const maven = Bun.which("mvn") ? "mvn" : "./mvnw";
  const only = module ? ["-pl", module, "-am"] : [];
  const pick = [
    `-Dtest=${stem}`,
    "-Dsurefire.failIfNoSpecifiedTests=false",
    "-DfailIfNoTests=false",
  ];
  return { cwd: resolve("."), argv: [maven, "-B", ...only, ...pick, "test"] };
}

function go(file: string): TestRun | null {
  const module = up(file, holds("go.mod"));
  if (!module) return null;
  const template = ["go", "test", "-count=1", "-run={tests}", "{dir}"];
  return { cwd: module, argv: renderRun(template, relative(module, resolve(file)), textOf(file)) };
}

function python(file: string): TestRun {
  const cwd = up(file, holds("pyproject.toml")) ?? resolve(".");
  const own = [cwd, resolve(".")]
    .map((d) => join(d, ".venv/bin/python"))
    .find((p) => existsSync(p));
  return {
    cwd,
    argv: [
      own ?? "python",
      "-m",
      "pytest",
      "-q",
      "-p",
      "no:cacheprovider",
      relative(cwd, resolve(file)),
    ],
  };
}

const JS_RUNNERS = [
  { name: "vitest", argv: ["npx", "--no-install", "vitest", "run"] },
  { name: "jest", argv: ["npx", "--no-install", "jest"] },
  { name: "mocha", argv: ["npx", "--no-install", "mocha"] },
] as const;

function script(file: string): TestRun | null {
  const configured = up(file, (d) =>
    ["ts", "mts", "js", "mjs"].some((e) => existsSync(join(d, `vitest.config.${e}`))),
  );
  if (configured) {
    return { cwd: configured, argv: [...JS_RUNNERS[0].argv, relative(configured, resolve(file))] };
  }
  for (const { name, argv } of JS_RUNNERS) {
    const cwd = up(file, (d) => textOf(join(d, "package.json")).includes(`"${name}"`));
    if (cwd) return { cwd, argv: [...argv, relative(cwd, resolve(file))] };
  }
  const cwd = up(file, holds("package.json"));
  if (!cwd) return null;
  const tests = textOf(join(cwd, "package.json"));
  const name = relative(cwd, resolve(file));
  if (/bun test/.test(tests)) return { cwd, argv: ["bun", "test", `./${name}`] };
  if (/--test\b/.test(tests)) {
    const loader = /tsx/.test(tests) ? ["--import", "tsx"] : [];
    return { cwd, argv: ["node", ...loader, "--test", name] };
  }
  return null;
}

function commandFor(file: string): TestRun | null {
  if (file.endsWith(".rs")) return rust(file);
  if (file.endsWith(".go")) return go(file);
  if (file.endsWith(".py")) return python(file);
  if (/\.(?:java|kt)$/.test(file)) return java(file);
  return /\.[cm]?[jt]sx?$/.test(file) ? script(file) : null;
}

/** So many of a change's test files are run. */
const MAX_RUNS = 6;

export function commandsFor(files: readonly string[]): readonly TestRun[] {
  const all = files.flatMap((f) => commandFor(f) ?? []);
  const seen = new Map(all.map((r) => [`${r.cwd} ${r.argv.join(" ")}`, r]));
  return [...seen.values()].slice(0, MAX_RUNS);
}
