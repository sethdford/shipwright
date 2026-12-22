import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface PrepIO {
  out(line: string): void;
  err(line: string): void;
}

interface DetectedStack {
  language: string;
  packageManager: string;
  framework: string;
  testCmd: string;
  buildCmd: string;
  lintCmd: string;
}

const HELP_TEXT = [
  "shipwright prep — Prepare a repository with CLAUDE.md, hooks, settings, and Definition of Done",
  "",
  "USAGE: shipwright prep [--check] [--force] [--help]",
  "",
  "OPTIONS:",
  "  --check    Audit existing repository prep readiness without modifying files",
  "  --force    Overwrite existing generated files",
  "  --help     Show this help message",
].join("\n");

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

const GO_STACK: DetectedStack = {
  language: "go",
  packageManager: "go",
  framework: "go",
  testCmd: "go test ./...",
  buildCmd: "go build ./...",
  lintCmd: "go vet ./...",
};

const RUST_STACK: DetectedStack = {
  language: "rust",
  packageManager: "cargo",
  framework: "rust",
  testCmd: "cargo test",
  buildCmd: "cargo build",
  lintCmd: "cargo clippy",
};

const GENERIC_STACK: DetectedStack = {
  language: "generic",
  packageManager: "make",
  framework: "none",
  testCmd: "make test",
  buildCmd: "make build",
  lintCmd: "make lint",
};

async function detectNodePm(root: string, ws: WorkspaceStore): Promise<string> {
  if (await ws.exists(`${root}/pnpm-lock.yaml`)) return "pnpm";
  if (await ws.exists(`${root}/yarn.lock`)) return "yarn";
  if (await ws.exists(`${root}/bun.lock`)) return "bun";
  if (await ws.exists(`${root}/bun.lockb`)) return "bun";
  return "npm";
}

function detectNodeFramework(deps: Record<string, string>): string {
  if (deps.express) return "express";
  if (deps.next) return "next";
  if (deps.react) return "react";
  if (deps.fastify) return "fastify";
  return "node";
}

async function detectNodeStack(
  pkgRaw: string,
  root: string,
  ws: WorkspaceStore,
): Promise<DetectedStack> {
  let pkg: PackageJson = {};
  try {
    pkg = JSON.parse(pkgRaw) as PackageJson;
  } catch {
    pkg = {};
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const isTs = Boolean(deps.typescript) || (await ws.exists(`${root}/tsconfig.json`));
  const pm = await detectNodePm(root, ws);
  return {
    language: isTs ? "typescript" : "nodejs",
    packageManager: pm,
    framework: detectNodeFramework(deps),
    testCmd: `${pm} test`,
    buildCmd: pkg.scripts?.build ? `${pm} run build` : `${pm} run check`,
    lintCmd: pkg.scripts?.lint ? `${pm} run lint` : `${pm} test`,
  };
}

function frameworkFor(lower: string) {
  if (lower.includes("fastapi")) return "fastapi";
  if (lower.includes("django")) return "django";
  if (lower.includes("flask")) return "flask";
  return "python";
}

function detectPythonStack(pyRaw: string): DetectedStack {
  const lower = pyRaw.toLowerCase();
  const framework = frameworkFor(lower);
  return {
    language: "python",
    packageManager: "pip",
    framework,
    testCmd: "pytest",
    buildCmd: "pip install -e .",
    lintCmd: "ruff check .",
  };
}

async function detectStack(root: string, ws: WorkspaceStore): Promise<DetectedStack> {
  const pkgRaw = await ws.readText(`${root}/package.json`);
  if (pkgRaw !== null) return detectNodeStack(pkgRaw, root, ws);
  const pyRaw =
    (await ws.readText(`${root}/pyproject.toml`)) ??
    (await ws.readText(`${root}/requirements.txt`));
  if (pyRaw !== null) return detectPythonStack(pyRaw);
  if (await ws.exists(`${root}/go.mod`)) return GO_STACK;
  if (await ws.exists(`${root}/Cargo.toml`)) return RUST_STACK;
  return GENERIC_STACK;
}

function renderClaudeMd(s: DetectedStack): string {
  return [
    "# Repository Agent Guide",
    "",
    "## Stack",
    `- Language: ${s.language}`,
    `- Package Manager: ${s.packageManager}`,
    `- Framework: ${s.framework}`,
    "",
    "## Commands",
    `- Test: \`${s.testCmd}\``,
    `- Build: \`${s.buildCmd}\``,
    `- Lint: \`${s.lintCmd}\``,
    "",
    "## Conventions",
    "- Run tests before committing changes.",
    "- Keep modules focused and well-typed.",
    "",
  ].join("\n");
}

function renderSettingsJson(s: DetectedStack): string {
  return `${JSON.stringify(
    {
      permissions: {
        allow: [`Bash(${s.testCmd})`, `Bash(${s.buildCmd})`, `Bash(${s.lintCmd})`, "Read", "Edit"],
        deny: ["Bash(rm -rf /)"],
      },
    },
    null,
    2,
  )}\n`;
}

function renderDodMd(s: DetectedStack): string {
  return [
    "# Definition of Done",
    "",
    `- [ ] All tests pass (\`${s.testCmd}\`)`,
    `- [ ] Build succeeds cleanly (\`${s.buildCmd}\`)`,
    `- [ ] Lint and type checks pass (\`${s.lintCmd}\`)`,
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

async function runCheck(root: string, ws: WorkspaceStore, io: PrepIO): Promise<number> {
  const checks = [
    `${root}/.claude/CLAUDE.md`,
    `${root}/.claude/settings.json`,
    `${root}/.claude/DEFINITION-OF-DONE.md`,
    `${root}/.claude/hooks/post-edit-check.sh`,
  ];
  let present = 0;
  for (const p of checks) {
    if (await ws.exists(p)) present++;
  }
  const score = Math.round((present / checks.length) * 100);
  const grade = gradeFor(score);
  io.out(`Repository Prep Audit — Score: ${score}/100 (Grade ${grade})`);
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
  const stack = await detectStack(root, ws);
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
  return 0;
}
