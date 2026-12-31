import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  commandProblem,
  detectProject,
  guideCommands,
  type ProjectFiles,
  type ProjectStack,
} from "../domain/project-commands";

export interface PrepIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright prep — Prepare a repository with CLAUDE.md, hooks, settings, and Definition of Done",
  "",
  "USAGE: shipwright prep [--check] [--force] [--help]",
  "",
  "OPTIONS:",
  "  --check    Check the generated files, and that the commands in them exist here. Changes nothing",
  "  --force    Overwrite existing generated files",
  "  --help     Show this help message",
].join("\n");

const PYTHON_FILES = [
  "pyproject.toml",
  "requirements.txt",
  "requirements-dev.txt",
  "setup.py",
  "setup.cfg",
  "tox.ini",
];
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];

async function readProject(root: string, ws: WorkspaceStore): Promise<ProjectFiles> {
  const names = await ws.listDir(root);
  const read = async (name: string | undefined) =>
    name && names.includes(name) ? ws.readText(`${root}/${name}`) : null;
  const python = await Promise.all(PYTHON_FILES.map(read));
  return {
    names,
    packageJson: await read("package.json"),
    makefile: await read(MAKEFILES.find((name) => names.includes(name))),
    python: python.filter((text) => text !== null).join("\n"),
  };
}

const NOT_FOUND = "none found in this project";
const shown = (command: string | null): string => (command ? `\`${command}\`` : NOT_FOUND);

function renderClaudeMd(s: ProjectStack): string {
  return [
    "# Repository Agent Guide",
    "",
    "## Stack",
    `- Language: ${s.language}`,
    `- Package Manager: ${s.packageManager}`,
    `- Framework: ${s.framework}`,
    "",
    "## Commands",
    `- Test: ${shown(s.testCmd)}`,
    `- Build: ${shown(s.buildCmd)}`,
    `- Lint: ${shown(s.lintCmd)}`,
    "",
    "## Conventions",
    "- Run tests before committing changes.",
    "- Keep modules focused and well-typed.",
    "",
  ].join("\n");
}

function renderSettingsJson(s: ProjectStack): string {
  const commands = [s.testCmd, s.buildCmd, s.lintCmd].filter((command) => command !== null);
  return `${JSON.stringify(
    {
      permissions: {
        allow: [...commands.map((command) => `Bash(${command})`), "Read", "Edit"],
        deny: ["Bash(rm -rf /)"],
      },
    },
    null,
    2,
  )}\n`;
}

function renderDodMd(s: ProjectStack): string {
  return [
    "# Definition of Done",
    "",
    ...(s.testCmd ? [`- [ ] All tests pass (${shown(s.testCmd)})`] : []),
    ...(s.buildCmd ? [`- [ ] Build succeeds cleanly (${shown(s.buildCmd)})`] : []),
    ...(s.lintCmd ? [`- [ ] Lint and type checks pass (${shown(s.lintCmd)})`] : []),
    "- [ ] Changes are scoped, documented, and free of secrets",
    "",
  ].join("\n");
}

const HOOK_SCRIPT = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'echo "shipwright post-edit verification hook ready"',
  "",
].join("\n");

async function writeIfAllowed(
  path: string,
  content: string,
  force: boolean,
  ws: WorkspaceStore,
  io: PrepIO,
  mode?: number,
): Promise<void> {
  if (!force && (await ws.exists(path))) {
    io.out(`Skipping existing file: ${path}`);
    return;
  }
  await ws.writeText(path, content, mode);
  io.out(`Generated: ${path}`);
}

function gradeFor(score: number) {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 50) return "C";
  return "D";
}

/** What is wrong with the commands that the guide gives to agents, one line each. */
function guideProblems(guide: string, files: ProjectFiles): readonly string[] {
  const commands = guideCommands(guide);
  const wrong = commands.flatMap((command) => {
    const problem = commandProblem(command, files);
    return problem ? [`${command}: ${problem}`] : [];
  });
  return /^- Test: `/m.test(guide) ? wrong : [...wrong, "no test command is given"];
}

async function runCheck(root: string, ws: WorkspaceStore, io: PrepIO): Promise<number> {
  const expected = [
    `${root}/.claude/CLAUDE.md`,
    `${root}/.claude/settings.json`,
    `${root}/.claude/DEFINITION-OF-DONE.md`,
    `${root}/.claude/hooks/post-edit-check.sh`,
  ];
  const missing: string[] = [];
  for (const path of expected) if (!(await ws.exists(path))) missing.push(`missing: ${path}`);
  const guide = await ws.readText(`${root}/.claude/CLAUDE.md`);
  const wrong = guide === null ? [] : guideProblems(guide, await readProject(root, ws));
  // A command that does not work costs a run as much as a missing file does.
  const checks = expected.length + (guide === null ? 0 : guideCommands(guide).length);
  const problems = [...missing, ...wrong];
  const score = Math.round((Math.max(0, checks - problems.length) / checks) * 100);
  io.out(`Repository Prep Audit — Score: ${score}/100 (Grade ${gradeFor(score)})`);
  for (const problem of problems) io.out(`  ✗ ${problem}`);
  io.out("Read, not run: the commands are looked up in the project's files.");
  return 0;
}

export async function runPrep(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PrepIO,
): Promise<number> {
  if (args.includes("help") || args.includes("--help") || args.includes("-h")) {
    io.out(HELP_TEXT);
    return 0;
  }
  const root = ws.cwd;
  if (args.includes("--check") || args.includes("check")) return runCheck(root, ws, io);
  const force = args.includes("--force") || args.includes("-f");
  const stack = detectProject(await readProject(root, ws));
  await writeIfAllowed(`${root}/.claude/CLAUDE.md`, renderClaudeMd(stack), force, ws, io);
  await writeIfAllowed(`${root}/.claude/settings.json`, renderSettingsJson(stack), force, ws, io);
  await writeIfAllowed(`${root}/.claude/DEFINITION-OF-DONE.md`, renderDodMd(stack), force, ws, io);
  await writeIfAllowed(
    `${root}/.claude/hooks/post-edit-check.sh`,
    HOOK_SCRIPT,
    force,
    ws,
    io,
    0o755,
  );
  if (stack.testCmd === null) {
    io.out(
      "No test command found. Add one to .claude/CLAUDE.md, or agents cannot check their work.",
    );
  }
  return 0;
}
