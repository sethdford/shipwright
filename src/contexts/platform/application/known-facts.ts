import { checkFacts, FACTS_PATH, filesUnder, type Known, parseFacts } from "../domain/repo-facts";
import type { EnvPorts, FactStore, TestKnowledge } from "../ports";
import { proveRepo } from "./prove-repo";

export interface FactPorts {
  readonly env: EnvPorts;
  readonly tests: TestKnowledge;
  readonly store: FactStore;
}

type Reader = (path: string) => Promise<string | null | undefined>;

/** Whether facts still hold for the files that `read` gives; null when one cannot be read. */
async function checkWith(
  { digest, now }: Pick<EnvPorts, "digest" | "now">,
  read: Reader,
  text: string | null,
): Promise<Known | null> {
  const facts = text === null ? null : parseFacts(text);
  if (!facts) return null;
  const held: Record<string, string | null> = {};
  for (const path of filesUnder(facts)) {
    const content = await read(path);
    if (content === undefined) return null;
    held[path] = content === null ? null : digest(content);
  }
  return { facts, ...checkFacts(facts, held, now()) };
}

/**
 * The facts for `ref`: those committed there, which a person merged, or what an earlier run on this computer
 * proved when they are missing or out of date. An agent's edit cannot change them, because the working tree
 * is not read.
 */
export async function knownFacts(
  ports: Pick<FactPorts, "env" | "store">,
  root: string,
  ref: string,
): Promise<Known | null> {
  const read: Reader = async (path) => {
    const text = await ports.env.source.fileAt(root, ref, path);
    return text.ok ? text.value : undefined;
  };
  const committed = await checkWith(ports.env, read, (await read(FACTS_PATH)) ?? null);
  if (committed && !committed.due) return committed;
  const proven = await checkWith(ports.env, read, await ports.store.latest(root));
  return proven && (!committed || !proven.due) ? proven : committed;
}

/** The facts in the working tree, for a person who looks at what they are about to commit. */
export async function factsInTree(
  env: Pick<EnvPorts, "source" | "digest" | "now">,
  root: string,
): Promise<Known | null> {
  const read: Reader = async (path) => {
    const text = await env.source.readFile(root, path);
    return text.ok ? text.value : undefined;
  };
  return checkWith(env, read, (await read(FACTS_PATH)) ?? null);
}

/** A run waits for this, so it is short: a suite that takes longer is recorded as slow. */
const COMMAND_MS = 5 * 60_000;
const TOTAL_MS = 8 * 60_000;

/** Proves the repository when nothing is known about it, or when what was known is out of date. */
export async function ensureFacts(ports: FactPorts, root: string, ref: string): Promise<string> {
  const known = await knownFacts(ports, root, ref);
  if (known && !known.due) return "";
  if (!(await ports.store.begin(root)))
    return "  ○ Another run is trying this repository's commands";
  const limits = { commandMs: COMMAND_MS, totalMs: TOTAL_MS };
  const proven = await proveRepo(ports.env, ports.tests, { root, ref, ...limits });
  if (!proven.ok)
    return `  ⚠ The repository's commands were not tried: ${proven.why.slice(0, 300)}`;
  await ports.store.save(root, proven.facts);
  const { setup, commands } = proven.facts;
  if (!setup.works) {
    return `  ⚠ This repository cannot be set up: ${setup.why.replace(/\s+/g, " ").slice(0, 300)}`;
  }
  const worked = commands.filter((c) => c.result !== "slow").map((c) => `\`${c.command}\``);
  return worked.length > 0
    ? `  Tried the repository's commands: ${worked.join(", ")} work`
    : "  ⚠ No command of this repository worked in a clean copy";
}
