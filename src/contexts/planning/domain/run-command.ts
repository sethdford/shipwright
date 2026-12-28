/**
 * How to run one acceptance test file. A template is an argv array (never a shell string)
 * with placeholders: {file} (repository path), {dir} ("./" + its directory, for `go test`),
 * {stem} (file name without extension, for `cargo test --test`), {module} (the folder above `src`, for
 * Maven) and {tests} (a pattern of the test functions in a Go file, because `go test` takes a package and
 * never a file).
 *
 * Sources, most trusted first: the operator's configured template, a template derived from
 * the project's own test command, then the template the test writer proposed (checked
 * against a list of known test runners).
 */
export type RunTemplate = readonly string[];

export type TemplateSource = "configured" | "derived" | "proposed";

const PLACEHOLDER = /\{(file|dir|stem|module|tests)\}/;
const SHELL_META = /[|&;<>()$`"'\\*?!{}[\]]/;

const RUNNERS = new Set([
  "bun",
  "npx",
  "pnpm",
  "yarn",
  "npm",
  "node",
  "deno",
  "pytest",
  "python",
  "python3",
  "go",
  "cargo",
  "jest",
  "vitest",
  "mocha",
  "rspec",
  "bundle",
  "mix",
  "dotnet",
  "mvn",
  "gradle",
  "./gradlew",
  "./mvnw",
  "phpunit",
  "vendor/bin/phpunit",
  "bash",
]);
const EVAL_FLAGS = new Set(["-e", "-c", "--eval", "-p", "--print", "-r", "--require", "--import"]);
const SCRIPT_RUNNERS = new Set(["bash", "node", "python", "python3", "deno", "bun"]);
const SUBCOMMANDS = new Set([
  "test",
  "run",
  "exec",
  "x",
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "rspec",
  "phpunit",
]);

const INSTALLED = /^(\.venv|venv|node_modules)\//;

/** Matches the Go tests that `content` declares, and every test when it declares none. */
function goTests(content: string): string {
  const names = [...content.matchAll(/^func ((?:Test|Example|Fuzz)\w*)\(/gm)].map((m) => m[1]);
  return names.length > 0 ? `^(${names.join("|")})$` : ".";
}

/** The argv for one file. */
export function renderRun(template: RunTemplate, path: string, content = ""): readonly string[] {
  const slash = path.lastIndexOf("/");
  const dir = slash < 0 ? "." : `./${path.slice(0, slash)}`;
  const base = path.slice(slash + 1);
  const dot = base.indexOf(".");
  const stem = dot <= 0 ? base : base.slice(0, dot);
  return template.map((arg) =>
    arg
      .replaceAll("{file}", path)
      .replaceAll("{dir}", dir)
      .replaceAll("{stem}", stem)
      .replaceAll("{module}", /^(.*?)(?:^|\/)src\//.exec(path)?.[1] || ".")
      .replaceAll("{tests}", () => goTests(content)),
  );
}

/** A proposed or configured template is usable when it names a known runner and a placeholder. */
export function templateProblem(template: RunTemplate): string | null {
  const [program] = template;
  if (program === undefined) return "empty command";
  if (!RUNNERS.has(program)) return `${program} is not a known test runner`;
  if (!template.some((a) => PLACEHOLDER.test(a)))
    return "command never names the test file ({file})";
  if (template.some((a) => EVAL_FLAGS.has(a.split("=")[0] ?? "")))
    return "command evaluates inline code";
  return null;
}

/**
 * Candidate repository-relative file paths named by a template (such as `bash run.sh {file}` or
 * `./gradlew`). Callers lock every candidate that exists in the repository so editing a helper
 * script cannot bypass the green gate.
 */
export function templateHelperPaths(template: RunTemplate): readonly string[] {
  const [program, ...args] = template;
  const out = new Set<string>();
  const add = (raw: string) => {
    const clean = normalizeRelative(raw);
    // Installed packages are not in git, so there is no version of them to lock. Each run copies
    // them from the trusted checkout, where no agent writes.
    if (clean !== null && !INSTALLED.test(clean)) out.add(clean);
  };
  if (program?.includes("/")) add(program);
  const scriptRunner = program !== undefined && SCRIPT_RUNNERS.has(program);
  for (const arg of args) {
    if (PLACEHOLDER.test(arg)) continue;
    const token = arg.startsWith("-") ? flagValue(arg) : arg;
    if (!token) continue;
    if (token.includes("/") || token.includes(".") || (scriptRunner && !SUBCOMMANDS.has(token))) {
      add(token);
    }
  }
  return [...out];
}

function flagValue(arg: string): string | null {
  const eq = arg.indexOf("=");
  return eq > 0 ? arg.slice(eq + 1) : null;
}

function normalizeRelative(raw: string): string | null {
  if (raw.length === 0 || raw.startsWith("/") || raw.startsWith("~") || /^[A-Za-z]:/.test(raw))
    return null;
  const stripped = raw.replace(/^(\.\/)+/, "");
  if (stripped.length === 0 || stripped.includes("\\") || stripped.includes("\0")) return null;
  const parts = stripped.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return stripped;
}

/**
 * A per-file template from the project's test command, or null when the command's shape is not
 * known (the caller then falls back to a proposed template). Only plain words are accepted: a
 * command with quotes, pipes or variables is not split.
 */
export function deriveTemplate(testCmd: string): RunTemplate | null {
  const words = testCmd
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length === 0 || words.some((w) => SHELL_META.test(w))) return null;
  const [a, b, c] = words;
  if (a === "go" && b === "test") return ["go", "test", "-count=1", "-run={tests}", "{dir}"];
  if (a === "cargo" && b === "test") return ["cargo", "test", "--test", "{stem}"];
  if (a === "npm" && (b === "test" || (b === "run" && c === "test"))) {
    return [...words.filter((w) => w !== "--"), "--", "{file}"];
  }
  // Only the test's own module and those it needs: another one may not build on this machine. One of them
  // without this test must not fail. Gradle has no such switch: there the
  // test writer names the module itself (":engine:test").
  if (/^(?:\.\/mvnw|mvn)$/.test(a ?? "") && words.at(-1) === "test") {
    const one = ["-Dtest={stem}", "-Dsurefire.failIfNoSpecifiedTests=false", "test"];
    const picked = words.some((w) => /^(?:-pl|--projects)/.test(w));
    return [...words.slice(0, -1), ...(picked ? [] : ["-pl", "{module}", "-am"]), ...one];
  }
  if (a === "env") return deriveWithEnv(words.slice(1));
  if (isFileRunner(words)) return [...withoutPathArgs(words), "{file}"];
  return null;
}

/** `env NAME=value… command`: the assignments stay in front of the command's own template. */
function deriveWithEnv(words: readonly string[]): RunTemplate | null {
  const at = words.findIndex((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
  if (at < 0) return null;
  const inner = deriveTemplate(words.slice(at).join(" "));
  return inner && ["env", ...words.slice(0, at), ...inner];
}

/** Drops positional paths and filters (`bun test ./src`, `pytest tests`): only the one file runs. */
function withoutPathArgs(words: readonly string[]): string[] {
  const kept: string[] = [];
  let flagValueNext = false;
  for (const [i, w] of words.entries()) {
    if (w.startsWith("-")) {
      kept.push(w);
      flagValueNext = !w.includes("=");
    } else if (i === 0 || flagValueNext || SUBCOMMANDS.has(w)) {
      kept.push(w);
      flagValueNext = false;
    }
  }
  return kept;
}

function isFileRunner(words: readonly string[]): boolean {
  const [a, b, c] = words;
  const tool = a === "npx" || a === "pnpm" || a === "yarn" || a === "bunx" ? b : a;
  if (a === "bun" && b === "test") return true;
  if (a === "bun" && b === "run" && c === "test") return false;
  if (b === "-m" && /^(\S*\/)?python3?$/.test(a ?? "")) return c === "pytest";
  if ((a === "pnpm" || a === "yarn") && b === "test") return true;
  if (tool === "vitest" || tool === "jest" || tool === "pytest" || tool === "mocha") return true;
  return a === "deno" && b === "test";
}

const PACKAGE_SCRIPT = /^(?:npm|pnpm|yarn)(?: run)? test\b/;
const WORKSPACE_TOOLS = [
  /\b(?:turbo|nx|lerna|rush|wireit|concurrently|npm-run-all)\b/,
  /\b(?:npm|pnpm|yarn|bun)\b[^&|;]*\s(?:-r|-ws?|-C|--recursive|--filter|--parallel)\b/,
  /\b(?:npm|pnpm|yarn|bun)\b[^&|;]*\s(?:--cwd|--prefix|--workspaces?|workspaces?)\b/,
];

/**
 * Whether `testCmd` starts a package.json script that passes the work on to the packages of a monorepo.
 * Such a script takes the name of a file for one of its own tasks, so nothing can be derived from it.
 */
export function testsManyPackages(testCmd: string, packageJson: string): boolean {
  if (!PACKAGE_SCRIPT.test(testCmd.trim())) return false;
  try {
    const script = JSON.parse(packageJson)?.scripts?.test;
    return typeof script === "string" && WORKSPACE_TOOLS.some((tool) => tool.test(script));
  } catch {
    return false;
  }
}

export type ChosenTemplate =
  | { readonly ok: true; readonly template: RunTemplate; readonly source: TemplateSource }
  | { readonly ok: false; readonly problem: string };

/** Picks the template to use, most trusted source first. */
export function chooseTemplate(input: {
  readonly configured?: RunTemplate;
  readonly testCmd?: string;
  readonly proposed?: RunTemplate;
}): ChosenTemplate {
  if (input.configured) {
    const problem = templateProblem(input.configured);
    if (problem) return { ok: false, problem: `configured acceptance command: ${problem}` };
    return { ok: true, template: input.configured, source: "configured" };
  }
  const derived = input.testCmd ? deriveTemplate(input.testCmd) : null;
  if (derived) return { ok: true, template: derived, source: "derived" };
  if (input.proposed) {
    const problem = templateProblem(input.proposed);
    if (problem) return { ok: false, problem: `proposed command: ${problem}` };
    return { ok: true, template: input.proposed, source: "proposed" };
  }
  return {
    ok: false,
    problem:
      'no way to run one test file: give "run" in acceptance.json (an argv with {file}, such as ["bun","test","{file}"]), or set acceptance.command',
  };
}
