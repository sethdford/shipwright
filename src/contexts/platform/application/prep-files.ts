import type { ProjectStack } from "../domain/project-commands";
import { type CommandFact, factsNote, type RepoFacts, type Role } from "../domain/repo-facts";

/** The commands for the generated files. `facts` is null when nothing was run. */
export interface PrepCommands {
  readonly stack: ProjectStack;
  readonly facts: RepoFacts | null;
}

const NOT_FOUND = "none found in this project";
const NOT_PROVEN = "none that works in a clean copy";

const looked = ({ stack }: PrepCommands, role: Role): string | null =>
  ({ test: stack.testCmd, build: stack.buildCmd, lint: stack.lintCmd })[role];

const proven = ({ facts }: PrepCommands, role: Role): CommandFact | undefined =>
  facts?.commands.find((c) => c.role === role);

/** The command for one role: a proven one, or what the project's files say when nothing was run. */
export const commandFor = (c: PrepCommands, role: Role): string | null =>
  c.facts ? (proven(c, role)?.command ?? null) : looked(c, role);

function line(c: PrepCommands, label: string, role: Role): string {
  const command = commandFor(c, role);
  if (!command) return `- ${label}: ${c.facts ? NOT_PROVEN : NOT_FOUND}`;
  return `- ${label}: \`${command}\`${c.facts ? "" : " (not run yet)"}`;
}

export function renderGuide(c: PrepCommands): string {
  const { stack: s, facts } = c;
  const note = facts ? factsNote(facts.commit, facts.commands) : "";
  return [
    "# Repository Agent Guide",
    "",
    "## Stack",
    `- Language: ${s.language}`,
    `- Package Manager: ${s.packageManager}`,
    `- Framework: ${s.framework}`,
    "",
    "## Commands",
    line(c, "Test", "test"),
    line(c, "Build", "build"),
    line(c, "Lint", "lint"),
    "",
    ...(note ? [note, ""] : []),
    "## Conventions",
    "- Run tests before committing changes.",
    "- Keep modules focused and well-typed.",
    "",
  ].join("\n");
}

export function renderSettings(c: PrepCommands): string {
  const commands = (["test", "build", "lint"] as const)
    .map((role) => commandFor(c, role))
    .filter((command) => command !== null);
  const allow = [...commands.map((command) => `Bash(${command})`), "Read", "Edit"];
  return `${JSON.stringify({ permissions: { allow, deny: ["Bash(rm -rf /)"] } }, null, 2)}\n`;
}

export function renderDone(c: PrepCommands): string {
  const item = (role: Role, words: string): readonly string[] => {
    const command = commandFor(c, role);
    return command ? [`- [ ] ${words} (\`${command}\`)`] : [];
  };
  const fails = proven(c, "test")?.result === "fails";
  return [
    "# Definition of Done",
    "",
    ...item("test", fails ? "No test fails that passed before" : "All tests pass"),
    ...item("build", "Build succeeds cleanly"),
    ...item("lint", "Lint and type checks pass"),
    "- [ ] Changes are scoped, documented, and free of secrets",
    "",
  ].join("\n");
}

export const HOOK_SCRIPT = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'echo "shipwright post-edit verification hook ready"',
  "",
].join("\n");
