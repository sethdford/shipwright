import { type Claim, guideClaims, uniqueClaims, workflowClaims } from "../domain/command-claims";
import { MANIFESTS, projectClaims } from "../domain/project-claims";
import { type Digests, PLAIN_COMMAND } from "../domain/repo-facts";
import type { EnvPorts, TestKnowledge } from "../ports";

const GUIDES = ["CONTRIBUTING.md", ".github/CONTRIBUTING.md", "docs/CONTRIBUTING.md", "README.md"];
const WORKFLOWS = /^\.github\/workflows\/[\w.-]+\.ya?ml$/;

/** A copy of the repository to read in. */
export interface Copy {
  readonly ports: EnvPorts;
  readonly dir: string;
}

export async function readIn(b: Copy, path: string): Promise<string | null> {
  const text = await b.ports.source.readFile(b.dir, path);
  return text.ok ? text.value : null;
}

export async function digestsOf(b: Copy, paths: readonly string[]): Promise<Digests> {
  const pairs = await Promise.all(
    [...new Set(paths)].map(async (path) => {
      const text = await readIn(b, path);
      return [path, text === null ? null : b.ports.digest(text)] as const;
    }),
  );
  return Object.fromEntries(pairs);
}

/** Every command that the repository names, the most reliable place first. */
export async function gatherClaims(
  b: Copy & { readonly tests: TestKnowledge; readonly tracked: readonly string[] },
): Promise<readonly Claim[]> {
  const entries = b.tracked.filter((path) => !path.includes("/"));
  const manifests = MANIFESTS.filter((name) => entries.includes(name));
  const texts: Record<string, string | null> = {};
  for (const name of manifests) texts[name] = await readIn(b, name);
  const from = manifests[0] ?? "README.md";
  const own = (await b.tests.testCommand(b.dir)).trim();
  const claims: Claim[] = PLAIN_COMMAND.test(own) ? [{ role: "test", command: own, from }] : [];
  claims.push(...projectClaims(entries, texts));
  for (const path of b.tracked.filter((p) => WORKFLOWS.test(p))) {
    claims.push(...workflowClaims((await readIn(b, path)) ?? "", path));
  }
  for (const path of GUIDES.filter((p) => b.tracked.includes(p))) {
    claims.push(...guideClaims((await readIn(b, path)) ?? "", path));
  }
  return uniqueClaims(claims);
}
