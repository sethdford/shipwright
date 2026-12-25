import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ROOT, trackedFiles } from "./rule-catalog";

/**
 * Every bash script under scripts/ must be started, or sourced, by something that runs (ADR-0068).
 * The port to TypeScript once left 68 scripts behind: a second pipeline and a second daemon that no
 * command could start, while CI kept testing them. A script counts as reachable when a workflow, the
 * CLI, a hook, src/ or another reachable script names it. Tests, docs and lists of paths don't count.
 */

/** Files that name scripts without running them. */
export const LISTS =
  /^(?:docs|website|\.claude\/(?!hooks\/|settings))|\.md$|^config\/(?:policy|agent-permissions)\.json$|^tools\/(?:arch|docs|assurance|port|models)\/|^src\/adapters\/agent\/agent-permissions\.ts$|^scripts\/lib\/pipeline-features\.json$|^\.(?:docker|npm)ignore$/;
export const TESTS =
  /-test\.sh$|\.test\.ts$|^src\/testing\/|^tests\/|^scripts\/fixtures\/|^scripts\/sw-test-all\.sh$|^scripts\/lib\/test-(?:helpers|isolate)\.sh$/;
/** Scripts that people run or source themselves, with the page that tells them to. */
export const FOR_PEOPLE: Readonly<Record<string, string>> = {
  "scripts/adapters/docker-deploy.sh": "website/src/content/docs/reference/configuration.mdx",
  "scripts/adapters/fly-deploy.sh": "website/src/content/docs/reference/configuration.mdx",
  "scripts/adapters/railway-deploy.sh": "website/src/content/docs/reference/configuration.mdx",
  "scripts/adapters/vercel-deploy.sh": "website/src/content/docs/reference/configuration.mdx",
};
export const COMMENT = /^\s*(?:#|\/\/|\*|\/\*)/;
const SCRIPT_NAME = /[\w.-]+\.sh\b/g;

export const isScript = (file: string) => /^scripts\/.+\.sh$/.test(file) && !TESTS.test(file);

function namesIn(text: string): ReadonlySet<string> {
  const code = text.split("\n").filter((line) => !COMMENT.test(line));
  return new Set(code.join("\n").match(SCRIPT_NAME) ?? []);
}

/** The scripts that nothing running can reach. `texts` maps each tracked file to its content. */
export function unreachableScripts(texts: ReadonlyMap<string, string>): string[] {
  const left = new Set([...texts.keys()].filter((f) => isScript(f) && !(f in FOR_PEOPLE)));
  const queue = [...texts.keys()].filter((f) => !isScript(f) && !LISTS.test(f) && !TESTS.test(f));
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    const names = namesIn(texts.get(file) ?? "");
    for (const script of left) {
      if (!names.has(basename(script))) continue;
      left.delete(script);
      queue.push(script);
    }
  }
  return [...left].sort();
}

/** Scripts kept for people whose page no longer mentions them. */
export function undocumentedForPeople(texts: ReadonlyMap<string, string>): string[] {
  return Object.entries(FOR_PEOPLE)
    .filter(([script, page]) => !texts.get(page)?.includes(basename(script)))
    .map(([script]) => script);
}

export async function scan(root = ROOT): Promise<string[]> {
  const files = (await trackedFiles(root)).filter(
    (f) => !/\.(?:png|ico|woff2?|gif|jpe?g)$/.test(f),
  );
  const texts = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  return [
    ...unreachableScripts(texts).map(
      (f) =>
        `BASH-REACH ${f} — nothing starts or sources this script. Connect it, or delete it with its tests (ADR-0068).`,
    ),
    ...undocumentedForPeople(texts).map(
      (f) => `BASH-REACH ${f} — kept for people, but ${FOR_PEOPLE[f]} no longer mentions it.`,
    ),
  ];
}

if (import.meta.main) {
  const found = await scan();
  for (const line of found) console.error(line);
  process.exit(found.length ? 1 : 0);
}
