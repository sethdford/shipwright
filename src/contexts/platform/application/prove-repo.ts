import { isTestFile } from "../../../shared/kernel/test-path";
import type { Claim } from "../domain/command-claims";
import { MANIFESTS } from "../domain/project-claims";
import type { CommandFact, RefusedCommand, RepoFacts, Role } from "../domain/repo-facts";
import { PLAIN_COMMAND } from "../domain/repo-facts";
import type { EnvPorts, TestKnowledge } from "../ports";
import { type HydrateOutcome, hydrate } from "./env-hydrate";
import { loadRecipe, tail } from "./env-run";
import { digestsOf, gatherClaims, readIn } from "./gather-claims";
import { runClaim, type Tried } from "./try-command";

export interface ProveOptions {
  readonly root: string;
  readonly ref: string;
  /** The longest that one command may take. */
  readonly commandMs: number;
  /** The longest that everything after the setup may take; what is left over is not tried. */
  readonly totalMs: number;
  readonly say?: (line: string) => void;
}

export type ProveOutcome =
  { readonly ok: true; readonly facts: RepoFacts } | { readonly ok: false; readonly why: string };

/** Enough for the project's own files, its CI and its guide; a list without an end would run for hours. */
const TRIES = 4;

interface Bench {
  readonly ports: EnvPorts;
  readonly tests: TestKnowledge;
  readonly o: ProveOptions;
  readonly dir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly tracked: readonly string[];
  readonly deadline: number;
}

/** Which tests fail each time, and which only sometimes. */
function compareRuns(first: Tried, second: Tried) {
  const failing = first.failing.filter((name) => second.failing.includes(name));
  const either = new Set([...first.failing, ...second.failing]);
  return { failing, flaky: [...either].filter((name) => !failing.includes(name)) };
}

const FILES_TRIED = 3;

/** The command for one test file, shown to work on a small one that this repository has. */
async function proveOneFile(b: Bench, testCmd: string): Promise<string | undefined> {
  for (const path of b.tracked.filter(isTestFile).slice(0, FILES_TRIED)) {
    const one = b.tests.oneFile(testCmd, path, (await readIn(b, path)) ?? "");
    if (!one || !PLAIN_COMMAND.test(one.template.join(" "))) return undefined;
    if (b.ports.now() >= b.deadline) return undefined;
    const ran = await runClaim(b.ports, b.tests, one.argv, b, b.deadline);
    if (ran.ended === "passes") return one.template.join(" ");
  }
  return undefined;
}

type Judged = { readonly fact: CommandFact } | { readonly refused: RefusedCommand };

async function judge(b: Bench, claim: Claim): Promise<Judged> {
  const { role, command, from } = claim;
  b.o.say?.(`  ${role}: ${command}`);
  const argv = command.split(" ");
  const ran = await runClaim(b.ports, b.tests, argv, b, b.deadline);
  const restsOn = await digestsOf(b, [from]);
  const base = {
    role,
    command,
    from,
    restsOn,
    seconds: ran.seconds,
    failing: [] as string[],
    flaky: [] as string[],
  };
  if (ran.ended === "slow" && role === "test") return { fact: { ...base, result: "slow" } };
  const usable = ran.ended === "passes" || (role === "test" && ran.failing.length > 0);
  if (!usable) return { refused: { role, command, from, why: ran.why } };
  if (role !== "test") return { fact: { ...base, result: "passes" } };
  // Once more: a test that fails only now and then must not be blamed on a later change.
  const again = await runClaim(b.ports, b.tests, argv, b, b.deadline);
  // A second run without an end says nothing about the tests, so the first one stands.
  const { failing, flaky } = compareRuns(ran, again.ended === "slow" ? ran : again);
  const oneFile = await proveOneFile(b, command);
  const result = failing.length > 0 ? "fails" : "passes";
  return { fact: { ...base, result, failing, flaky, ...(oneFile ? { oneFile } : {}) } };
}

/** Tries the claims for one role until one of them works. */
async function proveRole(b: Bench, claims: readonly Claim[], role: Role) {
  const refused: RefusedCommand[] = [];
  let slow: CommandFact | undefined;
  for (const claim of claims.filter((c) => c.role === role).slice(0, TRIES)) {
    if (b.ports.now() >= b.deadline) break;
    const judged = await judge(b, claim);
    if ("refused" in judged) refused.push(judged.refused);
    else if (judged.fact.result === "slow") slow ??= judged.fact;
    else return { fact: judged.fact, refused };
  }
  return { fact: slow, refused };
}

function whyNot(o: HydrateOutcome): string {
  if (!o.failure) return (o.problems ?? []).join("; ") || "the setup did not work";
  const outcome = o.failure.timedOut ? "took too long" : `ended with ${o.failure.exitCode}`;
  return `\`${o.failure.command.join(" ")}\` ${outcome}:\n${tail(o.failure.tail, 10)}`.slice(
    0,
    1900,
  );
}

async function gitWords(ports: EnvPorts, dir: string, ...args: string[]): Promise<string> {
  const ran = await ports.exec.run(["git", ...args], dir, {}, 60_000).catch(() => null);
  return ran?.exitCode === 0 ? ran.stdout : "";
}

type Setup = RepoFacts["setup"] & { readonly env: Readonly<Record<string, string>> };

/** Installs the packages as a run would, from the committed recipe or a recognised one. */
async function setUp(
  ports: EnvPorts,
  o: ProveOptions,
  dir: string,
  tracked: readonly string[],
): Promise<Setup> {
  const where = { root: o.root, dir, ref: o.ref, worktree: false, detect: true };
  const loaded = await loadRecipe(ports, where);
  const recipe = loaded.ok ? loaded.value?.recipe : undefined;
  o.say?.("Setting up a clean copy");
  const done = await hydrate(ports, { ...where, restoreOnly: false, trustWorktree: false });
  const works = done.status !== "failed" && done.status !== "invalid";
  const manifests = MANIFESTS.filter((name) => tracked.includes(name));
  const restsOn = await digestsOf({ ports, dir }, [...(recipe?.keyFiles ?? []), ...manifests]);
  return { works, why: works ? "" : whyNot(done), restsOn, env: recipe?.env ?? {} };
}

async function proveCommands(b: Bench): Promise<Pick<RepoFacts, "commands" | "refused">> {
  const claims = await gatherClaims(b);
  const commands: CommandFact[] = [];
  const refused: RefusedCommand[] = [];
  // Tests first: when the time runs out, they are what a run needs most.
  for (const role of ["test", "build", "lint"] as const) {
    const proven = await proveRole(b, claims, role);
    refused.push(...proven.refused);
    if (proven.fact) commands.push(proven.fact);
  }
  return { commands, refused };
}

async function proveIn(
  ports: EnvPorts,
  tests: TestKnowledge,
  o: ProveOptions,
  dir: string,
): Promise<ProveOutcome> {
  const commit = (await gitWords(ports, dir, "rev-parse", "HEAD")).trim();
  if (!commit) return { ok: false, why: "the copy of the repository has no commit" };
  const tracked = (await gitWords(ports, dir, "ls-files", "-z")).split("\0").filter(Boolean);
  const { env, ...setup } = await setUp(ports, o, dir, tracked);
  const deadline = ports.now() + o.totalMs;
  const found = setup.works
    ? await proveCommands({ ports, tests, o, dir, env, tracked, deadline })
    : { commands: [], refused: [] };
  const provenAt = new Date(ports.now()).toISOString();
  return { ok: true, facts: { version: 1, commit, provenAt, setup, ...found } };
}

/**
 * Sets the repository up in a clean clone and runs the commands that it names (ADR-0100). What worked is a
 * fact, what did not is listed as refused, and a repository that cannot be set up says so.
 */
export async function proveRepo(
  ports: EnvPorts,
  tests: TestKnowledge,
  o: ProveOptions,
): Promise<ProveOutcome> {
  const clone = await ports.scratch.clone(o.root, o.ref);
  if (!clone.ok) return { ok: false, why: clone.error.message };
  try {
    return await proveIn(ports, tests, o, clone.value);
  } finally {
    await ports.scratch.remove(clone.value);
  }
}
