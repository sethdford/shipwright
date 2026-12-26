/**
 * Keeps the README, the docs and the website true to the code. A page that names a version, a count
 * or a release is compared with the code (`facts.ts`). `--write` corrects the numbers; missing prose,
 * such as a release that nobody wrote about, needs a person.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { commands } from "../../src/cli/commands";
import { type DocFacts, readFacts } from "./facts";

const ROOT = resolve(import.meta.dir, "../..");
const WEBSITE = "website/src/content/docs";
const SIDEBAR = "website/astro.config.mjs";
/** Pages about the current version. Release guides (`guides/v18-…`) say what was true at the time. */
const ROOT_PAGES = [
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "STRATEGY.md",
  "docs/README.md",
  "docs/UPGRADING.md",
  "docs/architecture.md",
];
const RELEASE_GUIDE = /\/guides\/v\d+-/;
/** Older releases are summed up in the changelog only. */
const FIRST_COVERED_MAJOR = 10;

interface FactRule {
  readonly fact: keyof DocFacts;
  /** Matches the text before the value, the value, and the text after it. */
  readonly pattern: RegExp;
}

const SEMVER = "\\d+\\.\\d+\\.\\d+";
const rule = (fact: keyof DocFacts, before: string, value: string, after = ""): FactRule => ({
  fact,
  pattern: new RegExp(`(${before})(${value})(${after})`, "g"),
});

export const FACT_RULES: readonly FactRule[] = [
  rule("version", "sethdford/shipwright#v", SEMVER),
  rule("version", "git clone --branch v", SEMVER),
  rule("version", "git checkout v", SEMVER),
  rule("version", "badge/version-", SEMVER),
  rule("version", 'alt="v', SEMVER, '"'),
  rule("version", "current version is v", SEMVER),
  rule("commands", "\\b", "\\d+", "\\*{0,2} (?:TypeScript CLI |TypeScript |CLI )commands"),
  rule("commands", "\\ball ", "\\d+", " commands"),
  rule("demoChecks", "\\b", "\\d+", "\\*{0,2} (?:live )?checks\\b"),
  rule("mcpTools", "\\b", "\\d+", "[_ ]MCP[_ ][Tt]ools"),
  rule("rustPrograms", "\\b", "\\d+", " Rust (?:programs|verifiers)"),
  rule("theorems", "\\b", "\\d+", " Lean 4 theorems"),
  rule("coreTheorems", "\\b", "\\d+", " of them about the (?:shipped )?safety rules"),
  rule("stages", "\\b", "\\d+", "-stage pipeline"),
  rule("teamTemplates", "\\b", "\\d+", " team templates"),
  rule("pipelineTemplates", "\\b", "\\d+", " pipeline templates"),
  rule("capabilities", "\\b", "\\d+", " catalog entries"),
  rule("lastAdr", "ADR-0001 to ADR-", "\\d{4}"),
];

/** The page with every value corrected, and one line for each value that was wrong. */
export function applyFacts(
  page: string,
  text: string,
  facts: DocFacts,
): { readonly text: string; readonly problems: readonly string[] } {
  const problems: string[] = [];
  let fixed = text;
  for (const { fact, pattern } of FACT_RULES) {
    const right = facts[fact];
    fixed = fixed.replace(pattern, (all, before: string, value: string, after: string) => {
      if (value === right) return all;
      problems.push(`${page}: "${all.trim()}" should say ${right}. Run: bun run docs:gen`);
      return `${before}${right}${after}`;
    });
  }
  return { text: fixed, problems };
}

/** Major versions in the changelog, newest first. */
export function releasedMajors(changelog: string): readonly number[] {
  const majors = [...changelog.matchAll(/^## \[(\d+)\.\d+\.\d+\]/gm)].map((m) => Number(m[1]));
  return [...new Set(majors)].filter((m) => m >= FIRST_COVERED_MAJOR);
}

/** "v10 to v15" covers 10 through 15; "v19 and v20" and "v18.0" name each version. */
export function namesMajor(text: string, major: number): boolean {
  const ranges = [...text.matchAll(/\bv(\d+) to v(\d+)\b/g)];
  if (ranges.some((m) => Number(m[1]) <= major && major <= Number(m[2]))) return true;
  return new RegExp(`\\bv${major}(?![\\d])`).test(text);
}

export function coverageProblems(pages: {
  readonly version: string;
  readonly changelog: string;
  readonly readme: string;
  readonly sidebar: string;
}): readonly string[] {
  const problems: string[] = [];
  if (!pages.changelog.includes(`\n## [${pages.version}]`)) {
    problems.push(`CHANGELOG.md has no entry for ${pages.version}, the version in package.json.`);
  }
  const start = pages.readme.indexOf("\n## What's New");
  const news = start < 0 ? "" : (pages.readme.slice(start + 1).split(/\n## /)[0] ?? "");
  const labels = [...pages.sidebar.matchAll(/label: "([^"]+)", link:/g)]
    .map((m) => m[1])
    .join("\n");
  for (const major of releasedMajors(pages.changelog)) {
    if (!namesMajor(news, major)) {
      problems.push(`README.md: "What's New" does not mention v${major}. Say what it added.`);
    }
    if (!namesMajor(labels, major)) {
      problems.push(`${SIDEBAR}: no guide in the sidebar covers v${major}. Write or extend one.`);
    }
  }
  return problems;
}

/** Commands that the architecture page's table leaves out. */
export function unlistedCommands(names: readonly string[], architecture: string): string[] {
  return names
    .filter((name) => !architecture.includes(`\`${name}\``))
    .map((name) => `docs/architecture.md: \`${name}\` is missing from the command table.`);
}

function currentPages(root: string): readonly string[] {
  const site = readdirSync(join(root, WEBSITE), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.mdx?$/.test(f))
    .map((f) => `${WEBSITE}/${f}`)
    .filter((f) => !RELEASE_GUIDE.test(f));
  return [...ROOT_PAGES, ...site.sort()];
}

export function checkFacts(root: string, write: boolean): readonly string[] {
  const facts = readFacts(root);
  const read = (file: string): string => readFileSync(join(root, file), "utf8");
  const problems: string[] = [];
  for (const page of currentPages(root)) {
    const before = read(page);
    const result = applyFacts(page, before, facts);
    if (!write) problems.push(...result.problems);
    else if (result.text !== before) writeFileSync(join(root, page), result.text);
  }
  const coverage = coverageProblems({
    version: facts.version,
    changelog: read("CHANGELOG.md"),
    readme: read("README.md"),
    sidebar: read(SIDEBAR),
  });
  const names = commands.map((c) => c.name);
  return [...problems, ...coverage, ...unlistedCommands(names, read("docs/architecture.md"))];
}

if (import.meta.main) {
  const write = Bun.argv.includes("--write");
  const problems = checkFacts(ROOT, write);
  for (const p of problems) console.error(`DOCS_FACTS ${p}`);
  // Writing goes on to the other generators; `docs:check` still fails on what is left.
  if (problems.length > 0) process.exit(write ? 0 : 1);
  console.log("docs:facts ok — the README, docs and website match the code");
}
