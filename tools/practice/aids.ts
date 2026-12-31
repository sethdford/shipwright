/** What an agent can be told before it starts, for the comparisons. All of it is made without a model. */
import { screenFacts } from "../../src/adapters/env/repo-facts";
import { GitRepoDocs } from "../../src/adapters/git/git-repo-docs";
import { GitRepoHistory } from "../../src/adapters/git/git-repo-history";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import { NodeFileReader } from "../../src/adapters/state/node-file-reader";
import { findRules } from "../../src/contexts/governance";
import { extractFacts } from "../../src/contexts/intelligence";
import { type FactPorts, factsNote, proveRepo } from "../../src/contexts/platform";
import { isTestPath } from "../../src/shared/kernel/test-path";
import { git } from "./exercises";

const LIMITS = { commandMs: 30 * 60_000, totalMs: 60 * 60_000 };

/** What Shipwright proves about the repository at `ref`, and the rules it finds there. */
export async function packAt(ports: FactPorts, root: string, ref: string): Promise<string> {
  const proven = await proveRepo(ports.env, ports.tests, { root, ref, ...LIMITS });
  if (!proven.ok) throw new Error(proven.why);
  const { commit, commands } = screenFacts(proven.facts);
  const runner = new BunProcessRunner();
  const docs = new GitRepoDocs(runner, new NodeFileReader());
  const found = await findRules(docs, new GitRepoHistory(runner), { root, ref });
  if (!found.ok) throw new Error(found.error.message);
  const rules = found.value.rules.map((r) => `- ${r.title}. ${r.rule}`);
  const told = rules.length > 0 ? `## Rules Of This Repository\n${rules.join("\n")}` : "";
  return [factsNote(commit, commands), told].filter(Boolean).join("\n\n");
}

const OUTLINE_CHARS = 24_000;
const PER_FILE = 12;

/** Every source file with what it defines, at the commit where the task starts. */
export function outlineAt(root: string, ref: string): string {
  const files = git(root, "ls-tree", "-r", "--name-only", "-z", ref).split("\0").filter(Boolean);
  const lines: string[] = [];
  let size = 0;
  for (const path of files.filter((p) => !isTestPath(p))) {
    const { lang, symbols } = extractFacts(path, git(root, "show", `${ref}:${path}`));
    if (lang === "other" || symbols.length === 0) continue;
    const names = symbols.filter((s) => !s.container).slice(0, PER_FILE);
    const line = `- ${path}: ${names.map((s) => `${s.name} (${s.line})`).join(", ")}`;
    size += line.length + 1;
    if (size > OUTLINE_CHARS) break;
    lines.push(line);
  }
  return lines.length > 0 ? `## Files And What They Define (line)\n${lines.join("\n")}` : "";
}
