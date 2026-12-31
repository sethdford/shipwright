import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { detectProject } from "../domain/project-commands";
import { FACTS_PATH, type RepoFacts, renderFacts } from "../domain/repo-facts";
import type { EnvPorts, TestKnowledge } from "../ports";
import { factsInTree } from "./known-facts";
import { checkPrep } from "./prep-check";
import {
  HOOK_SCRIPT,
  type PrepCommands,
  renderDone,
  renderGuide,
  renderSettings,
} from "./prep-files";
import { type PrepIO, readProject } from "./prep-project";
import { proveRepo } from "./prove-repo";

/** What it takes to run the project's commands. */
export interface PrepPorts {
  readonly env: EnvPorts;
  readonly tests: TestKnowledge;
}

const HELP_TEXT = [
  "shipwright prep — Prove a repository's commands and write CLAUDE.md, settings, hooks and Definition of Done",
  "",
  "USAGE: shipwright prep [--check] [--force] [--no-run] [--help]",
  "",
  "Sets the last commit up in a clean copy, runs the commands that the project names, and writes down",
  "only what worked. The project's own code runs on this computer, as when you run its tests.",
  "",
  "OPTIONS:",
  "  --check    Grade the generated files: a command counts only when it ran. Changes nothing",
  "  --force    Overwrite existing generated files",
  "  --no-run   Only look the commands up in the project's files, and mark them as not run",
  "  --help     Show this help message",
].join("\n");

/** A person waits for it and can stop it, so a slow suite gets its time. */
const LIMITS = { commandMs: 30 * 60_000, totalMs: 90 * 60_000 };

interface Writer {
  readonly root: string;
  readonly ws: WorkspaceStore;
  readonly io: PrepIO;
  readonly force: boolean;
}

async function writeIfAllowed(w: Writer, name: string, content: string, mode?: number) {
  const path = `${w.root}/${name}`;
  if (!w.force && (await w.ws.exists(path))) {
    w.io.out(`Skipping existing file: ${path}`);
    return;
  }
  await w.ws.writeText(path, content, mode);
  w.io.out(`Generated: ${path}`);
}

async function writeFiles(w: Writer, c: PrepCommands): Promise<void> {
  await writeIfAllowed(w, ".claude/CLAUDE.md", renderGuide(c));
  await writeIfAllowed(w, ".claude/settings.json", renderSettings(c));
  await writeIfAllowed(w, ".claude/DEFINITION-OF-DONE.md", renderDone(c));
  await writeIfAllowed(w, ".claude/hooks/post-edit-check.sh", HOOK_SCRIPT, 0o755);
}

function report(facts: RepoFacts, io: PrepIO): void {
  for (const { role, command, result, seconds, failing } of facts.commands) {
    const known = failing.length > 0 ? `; ${failing.length} tests fail without any change` : "";
    io.out(`  ✓ ${role}: ${command} (${result}, ${Math.round(seconds)} s${known})`);
  }
  for (const { role, command, why } of facts.refused) io.out(`  ✗ ${role}: ${command}: ${why}`);
}

type Tried = { readonly facts: RepoFacts | null } | "cannot be set up";

/** Runs the commands. A folder without a commit has nothing to copy, so its commands are only looked up. */
async function tryCommands(root: string, io: PrepIO, ports: PrepPorts): Promise<Tried> {
  const say = (line: string) => io.out(line);
  const proven = await proveRepo(ports.env, ports.tests, { root, ref: "HEAD", ...LIMITS, say });
  if (!proven.ok) {
    io.out(`The commands were not run: ${proven.why}`);
    return { facts: null };
  }
  const { setup } = proven.facts;
  if (setup.works) {
    report(proven.facts, io);
    return { facts: proven.facts };
  }
  io.err(`This repository cannot be set up, so nothing was written.\n${setup.why}`);
  io.err("Write a recipe with `shipwright env init`, or see what works without running: --no-run");
  return "cannot be set up";
}

export async function runPrep(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PrepIO,
  ports: () => PrepPorts,
): Promise<number> {
  if (args.includes("help") || args.includes("--help") || args.includes("-h")) {
    io.out(HELP_TEXT);
    return 0;
  }
  const root = ws.cwd;
  if (args.includes("--check") || args.includes("check")) {
    return checkPrep(root, ws, io, await factsInTree(ports().env, root));
  }
  const force = args.includes("--force") || args.includes("-f");
  const tried = args.includes("--no-run") ? { facts: null } : await tryCommands(root, io, ports());
  if (tried === "cannot be set up") return 1;
  const { facts } = tried;
  const stack = detectProject(await readProject(root, ws));
  await writeFiles({ root, ws, io, force }, { stack, facts });
  if (facts) {
    // Always the newest: old facts next to new ones would only be held back.
    await ws.writeText(`${root}/${FACTS_PATH}`, renderFacts(facts));
    io.out(`Generated: ${root}/${FACTS_PATH} (commit it, and every run knows what works here)`);
  }
  const tested = facts ? facts.commands.some((c) => c.role === "test") : stack.testCmd !== null;
  if (!tested) {
    io.out("No test command works here yet. Without one, agents cannot check their work.");
  }
  return 0;
}
