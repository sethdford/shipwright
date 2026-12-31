import { z } from "zod";

/**
 * What Shipwright proved about a repository by running it (ADR-0100). Only a command that ran is a fact.
 * Each fact names the files it rests on and what they held then, so it is held back once they change.
 */
export const FACTS_PATH = ".shipwright/facts.json";

export const ROLES = ["build", "lint", "test"] as const;
export type Role = (typeof ROLES)[number];

/** Plain words only: nothing that a shell would read as more than one argument list. */
export const PLAIN_COMMAND = /^[\w./:=@,+^-]+(?: [\w./:=@,+^{}-]+)*$/;

const command = z.string().min(1).max(500).regex(PLAIN_COMMAND, "not a plain command");
const digests = z.record(z.string().min(1).max(512), z.string().max(128).nullable());
const names = z.array(z.string().min(1).max(300)).max(50);

const commandFact = z.strictObject({
  role: z.enum(ROLES),
  command,
  /** `fails`: it runs, and some of its tests fail without any change. `slow`: it did not end in time. */
  result: z.enum(["passes", "fails", "slow"]),
  seconds: z.number().min(0),
  /** The file that names the command, or that shows which tool the project uses. */
  from: z.string().min(1).max(512),
  restsOn: digests,
  failing: names.default([]),
  flaky: names.default([]),
  /** Runs one test file, with a placeholder such as {file}; proven with a file of this repository. */
  oneFile: command.optional(),
});
export type CommandFact = z.infer<typeof commandFact>;

const refused = z.strictObject({
  role: z.enum(ROLES),
  command,
  from: z.string().min(1).max(512),
  why: z.string().max(400),
});
export type RefusedCommand = z.infer<typeof refused>;

export const factsSchema = z.strictObject({
  version: z.literal(1),
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  provenAt: z.string().max(40),
  setup: z.strictObject({
    works: z.boolean(),
    /** Why it cannot be set up. */
    why: z.string().max(2000).default(""),
    restsOn: digests,
  }),
  commands: z.array(commandFact).max(10),
  /** What was tried and did not work, so that nobody is told to use it. */
  refused: z.array(refused).max(30).default([]),
});
export type RepoFacts = z.infer<typeof factsSchema>;

/** The facts in `text`, or null when it holds none that can be trusted to have this shape. */
export function parseFacts(text: string): RepoFacts | null {
  try {
    const parsed = factsSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const renderFacts = (facts: RepoFacts): string => `${JSON.stringify(facts, null, 2)}\n`;

export type Digests = Readonly<Record<string, string | null>>;

/** Every file that some fact rests on. */
export function filesUnder(facts: RepoFacts): readonly string[] {
  const all = [facts.setup.restsOn, ...facts.commands.map((c) => c.restsOn)];
  return [...new Set(all.flatMap((d) => Object.keys(d)))];
}

const changed = (then: Digests, now: Digests): readonly string[] =>
  Object.keys(then).filter((path) => then[path] !== (now[path] ?? null));

export interface HeldBack {
  readonly fact: CommandFact;
  /** The files that changed since it was proven. */
  readonly changed: readonly string[];
}

export interface CheckedFacts {
  readonly commit: string;
  readonly current: readonly CommandFact[];
  readonly held: readonly HeldBack[];
  /** True when proving again could teach something: a fact is held back, or what stopped it changed. */
  readonly due: boolean;
}

/** What failed for a reason outside the repository, such as a registry that was down, is tried again. */
const TRY_AGAIN_MS = 24 * 60 * 60_000;

export interface Known extends CheckedFacts {
  readonly facts: RepoFacts;
}

/** Splits facts into those that still rest on the same files, and those that wait to be proven again. */
export function checkFacts(facts: RepoFacts, now: Digests, at: number): CheckedFacts {
  const judged = facts.commands.map((fact) => ({ fact, changed: changed(fact.restsOn, now) }));
  const held = judged.filter((j) => j.changed.length > 0);
  const incomplete = !facts.setup.works || !facts.commands.some((c) => c.role === "test");
  const age = at - Date.parse(facts.provenAt);
  const old = Number.isNaN(age) || age >= TRY_AGAIN_MS;
  return {
    commit: facts.commit,
    current: judged.filter((j) => j.changed.length === 0).map((j) => j.fact),
    held,
    due: held.length > 0 || (incomplete && (old || changed(facts.setup.restsOn, now).length > 0)),
  };
}

/** The proven test command. One that did not end in time is no command to rely on. */
export const provenTest = (facts: readonly CommandFact[]): CommandFact | undefined =>
  facts.find((f) => f.role === "test" && f.result !== "slow");

const SHOWN = 15;
const list = (items: readonly string[]): string => {
  const more = items.length > SHOWN ? `, and ${items.length - SHOWN} more` : "";
  return `${items.slice(0, SHOWN).join(", ")}${more}`;
};

const duration = (seconds: number): string =>
  seconds < 90 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`;

function commandLines(f: CommandFact): readonly string[] {
  const took = duration(f.seconds);
  if (f.result === "slow") {
    return [
      `- The whole test suite (\`${f.command}\`) takes more than ${took}: run only the tests that matter.`,
    ];
  }
  const ends = f.result === "passes" ? "passes" : "runs, and fails without any change";
  return [
    `- ${f.role[0]?.toUpperCase()}${f.role.slice(1)}: \`${f.command}\` (${ends}, ${took})`,
    ...(f.oneFile ? [`- One test file: \`${f.oneFile}\``] : []),
    ...(f.failing.length > 0 ? [`- These tests already fail: ${list(f.failing)}`] : []),
    ...(f.flaky.length > 0 ? [`- These tests pass only sometimes: ${list(f.flaky)}`] : []),
  ];
}

/** What an agent is told at the start of its work; empty when nothing is proven. */
export function factsNote(commit: string, facts: readonly CommandFact[]): string {
  if (facts.length === 0) return "";
  return [
    "## What Works In This Repository",
    `Shipwright ran these on ${commit.slice(0, 10)}, in a clean copy:`,
    ...facts.flatMap(commandLines),
  ].join("\n");
}
