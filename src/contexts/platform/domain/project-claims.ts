import type { Claim } from "./command-claims";
import { detectProject, type ProjectFiles } from "./project-commands";
import type { Role } from "./repo-facts";

/** The files in a project's root folder that decide which commands it has, the most telling first. */
export const MANIFESTS: readonly string[] = [
  "package.json",
  "pyproject.toml",
  "tox.ini",
  "setup.cfg",
  "setup.py",
  "pytest.ini",
  "requirements-dev.txt",
  "requirements.txt",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "deno.json",
  "GNUmakefile",
  "makefile",
  "Makefile",
];

const PYTHON = new Set([
  "pyproject.toml",
  "tox.ini",
  "setup.cfg",
  "setup.py",
  "pytest.ini",
  "requirements-dev.txt",
  "requirements.txt",
]);
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];

/** What `detectProject` needs, from texts by file name. */
export function projectFiles(
  names: readonly string[],
  texts: Readonly<Record<string, string | null>>,
): ProjectFiles {
  const python = Object.keys(texts).filter((name) => PYTHON.has(name));
  const makefile = MAKEFILES.find((name) => names.includes(name));
  return {
    names,
    packageJson: texts["package.json"] ?? null,
    makefile: makefile ? (texts[makefile] ?? null) : null,
    python: python.map((name) => texts[name] ?? "").join("\n"),
  };
}

/** The commands in the project's own files. `make` ones come from the Makefile, others from the manifest. */
export function projectClaims(
  names: readonly string[],
  texts: Readonly<Record<string, string | null>>,
): readonly Claim[] {
  const stack = detectProject(projectFiles(names, texts));
  const makefile = MAKEFILES.find((name) => names.includes(name));
  const manifest = MANIFESTS.find((name) => names.includes(name)) ?? "README.md";
  const claim = (role: Role, command: string | null): readonly Claim[] =>
    command === null
      ? []
      : [{ role, command, from: command.startsWith("make ") && makefile ? makefile : manifest }];
  // Installing the project is part of its setup, not a build that a change has to pass.
  const build = stack.buildCmd?.startsWith("pip ") ? null : stack.buildCmd;
  return [
    ...claim("test", stack.testCmd),
    ...claim("build", build),
    ...claim("lint", stack.lintCmd),
  ];
}
