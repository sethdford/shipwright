/**
 * The commands that a project really has. Pure (F1): the caller reads the files.
 *
 * An agent that is told to run a command that does not exist wastes its turns on it, so a command that
 * cannot be found here is null, never a guess.
 */

/** What the caller found in the project's root folder. Texts are null when the file is not there. */
export interface ProjectFiles {
  readonly names: readonly string[];
  readonly packageJson: string | null;
  readonly makefile: string | null;
  /** pyproject.toml, requirements*.txt, setup.py, setup.cfg and tox.ini, joined. */
  readonly python: string;
}

export interface ProjectStack {
  readonly language: string;
  readonly packageManager: string;
  readonly framework: string;
  readonly testCmd: string | null;
  readonly buildCmd: string | null;
  readonly lintCmd: string | null;
}

interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly scripts?: Record<string, string>;
}

const GO: ProjectStack = {
  language: "go",
  packageManager: "go",
  framework: "go",
  testCmd: "go test ./...",
  buildCmd: "go build ./...",
  lintCmd: "go vet ./...",
};

const RUST: ProjectStack = {
  language: "rust",
  packageManager: "cargo",
  framework: "rust",
  testCmd: "cargo test",
  buildCmd: "cargo build",
  lintCmd: "cargo clippy",
};

const LOCKS: Readonly<Record<string, string>> = {
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
};

function parsePackage(raw: string): PackageJson {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as PackageJson) : {};
  } catch {
    return {};
  }
}

/** `npm init` writes a test script that only fails, so it is not a test command. */
const isReal = (script: unknown): boolean =>
  typeof script === "string" && script.trim() !== "" && !script.includes("no test specified");

/** The targets that a Makefile defines at the start of a line, without assignments such as `X := 1`. */
export function makeTargets(makefile: string | null): ReadonlySet<string> {
  const rules = (makefile ?? "").matchAll(/^([A-Za-z][^:=#\n]*):(?!=)/gm);
  return new Set([...rules].flatMap((m) => (m[1] ?? "").trim().split(/\s+/)));
}

const firstOf = (names: readonly string[], known: (name: string) => boolean, prefix: string) => {
  const hit = names.find(known);
  return hit ? `${prefix} ${hit}` : null;
};

function nodeStack(raw: string, names: ReadonlySet<string>): ProjectStack {
  const pkg = parsePackage(raw);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const lock = Object.keys(LOCKS).find((file) => names.has(file));
  const pm = LOCKS[lock ?? ""] ?? "npm";
  const has = (script: string) => isReal(pkg.scripts?.[script]);
  return {
    language: deps.typescript || names.has("tsconfig.json") ? "typescript" : "nodejs",
    packageManager: pm,
    framework: ["express", "next", "react", "fastify"].find((name) => deps[name]) ?? "node",
    // `bun test` is Bun's own test runner, not the script.
    testCmd: firstOf(["test"], has, pm === "bun" ? "bun run" : pm),
    buildCmd: firstOf(["build", "compile"], has, `${pm} run`),
    lintCmd: firstOf(["lint", "check", "typecheck"], has, `${pm} run`),
  };
}

function pythonTestCmd(python: string, names: ReadonlySet<string>): string | null {
  if (/\bpytest\b/.test(python)) return "pytest";
  return names.has("pytest.ini") || names.has("conftest.py") ? "pytest" : null;
}

function pythonLintCmd(python: string, names: ReadonlySet<string>): string | null {
  if (/\bruff\b/.test(python) || names.has("ruff.toml")) return "ruff check .";
  return /\bflake8\b/.test(python) || names.has(".flake8") ? "flake8" : null;
}

function pythonStack(python: string, names: ReadonlySet<string>): ProjectStack {
  const lower = python.toLowerCase();
  const installable = names.has("setup.py") || python.includes("[build-system]");
  return {
    language: "python",
    packageManager: "pip",
    framework: ["fastapi", "django", "flask"].find((name) => lower.includes(name)) ?? "python",
    testCmd: pythonTestCmd(python, names),
    buildCmd: installable ? "pip install -e ." : null,
    lintCmd: pythonLintCmd(python, names),
  };
}

function toolStack(files: ProjectFiles, names: ReadonlySet<string>): ProjectStack {
  if (files.packageJson !== null) return nodeStack(files.packageJson, names);
  if (files.python !== "" || files.names.some((name) => name.endsWith(".py"))) {
    return pythonStack(files.python, names);
  }
  if (names.has("go.mod")) return GO;
  if (names.has("Cargo.toml")) return RUST;
  const none = { testCmd: null, buildCmd: null, lintCmd: null };
  const packageManager = files.makefile === null ? "none" : "make";
  return { language: "generic", packageManager, framework: "none", ...none };
}

/** The project's language and commands. A Makefile fills in what the language's own files do not say. */
export function detectProject(files: ProjectFiles): ProjectStack {
  const stack = toolStack(files, new Set(files.names));
  const targets = makeTargets(files.makefile);
  const make = (...names: readonly string[]) => firstOf(names, (n) => targets.has(n), "make");
  return {
    ...stack,
    testCmd: stack.testCmd ?? make("test", "tests"),
    buildCmd: stack.buildCmd ?? make("build", "all"),
    lintCmd: stack.lintCmd ?? make("lint", "check"),
  };
}

/** The `- Test: \`…\`` lines of a guide. */
export function guideCommands(guide: string): readonly string[] {
  return [...guide.matchAll(/^- (?:Test|Build|Lint): `([^`]+)`/gm)].map((m) => m[1] ?? "");
}

/** `npm run build` or `npm test`. `bun test` is Bun's own runner and needs no script. */
const SCRIPT = /^(?:(?:npm|pnpm|yarn|bun) run (\w[\w:.-]*)|(?:npm|pnpm|yarn) (test))(?=\s|$)/;

/** Why `command` cannot work in this project, or null when nothing speaks against it. */
export function commandProblem(command: string, files: ProjectFiles): string | null {
  const target = /^make ([\w./-]+)/.exec(command)?.[1];
  if (target) {
    return makeTargets(files.makefile).has(target) ? null : `the Makefile has no target ${target}`;
  }
  const [, named, test] = SCRIPT.exec(command) ?? [];
  const script = named ?? test;
  if (!script) return null;
  const scripts = files.packageJson === null ? {} : (parsePackage(files.packageJson).scripts ?? {});
  return isReal(scripts[script]) ? null : `package.json has no script ${script}`;
}
