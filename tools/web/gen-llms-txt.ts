/**
 * Generates AI-native `/llms.txt` and `/llms-full.txt` in `website/public/`
 * from the Starlight docs corpus and generated CLI reference.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const DOCS_DIR = join(REPO_ROOT, "website", "src", "content", "docs");
const PUBLIC_DIR = join(REPO_ROOT, "website", "public");
const SITE_BASE = "https://sethdford.github.io/shipwright";

const VERSION = (
  JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string }
).version;
const CLI_REFERENCE = join(REPO_ROOT, "docs", "reference", "cli.md");
const FRONTIER_GROUP = "Verified autonomy, release by release";
const REMOVED_GROUP = "Earlier releases, whose commands were removed after v20";
/** Pages only about commands that are gone. An agent that read them would try to run those. */
const isRemoved = (slug: string): boolean =>
  /^guides\/(v([6-9]|1[6-8])-|self-evolving-factory$)/.test(slug);

/** Commands in the generated CLI reference, so the count cannot drift from the registry. */
function commandCount(): number {
  return (readFileSync(CLI_REFERENCE, "utf8").match(/^## `/gm) ?? []).length;
}

interface DocEntry {
  readonly slug: string;
  readonly url: string;
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

function walkMdx(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkMdx(full));
    else if (name !== "404.md" && (name.endsWith(".mdx") || name.endsWith(".md"))) out.push(full);
  }
  return out;
}

function parseFrontmatter(raw: string): { title: string; description: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { title: "Shipwright", description: "", body: raw.trim() };
  const fm = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  const title =
    fm
      .match(/^title:\s*(.+)$/m)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") ?? "Shipwright";
  const description =
    fm
      .match(/^description:\s*(.+)$/m)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") ?? "";
  return { title, description, body };
}

function loadEntries(): DocEntry[] {
  return walkMdx(DOCS_DIR).map((file) => {
    const rel = relative(DOCS_DIR, file).replace(/\\/g, "/");
    const slug = rel.replace(/(?:^|\/)index\.mdx?$/, "").replace(/\.mdx?$/, "");
    const url = slug ? `${SITE_BASE}/${slug}/` : `${SITE_BASE}/`;
    const { title, description, body } = parseFrontmatter(readFileSync(file, "utf8"));
    return { slug: slug || "home", url, title, description, body };
  });
}

function renderIndex(entries: readonly DocEntry[]): string {
  const groups: Record<string, DocEntry[]> = {
    [FRONTIER_GROUP]: [],
    Guides: [],
    Reference: [],
    "Getting Started & Overview": [],
    [REMOVED_GROUP]: [],
  };
  const frontierSlugs = new Set([
    "guides/formal-verification",
    "guides/trust-and-attestations",
    "guides/verification-frontier",
    "guides/adversarial-redteam",
    "guides/a2a-protocol",
  ]);
  /** Every release guide (`guides/v18-…`), so that a new one needs no change here. */
  const isFrontier = (slug: string): boolean =>
    /^guides\/v\d+-/.test(slug) || frontierSlugs.has(slug);
  for (const e of entries) {
    if (isRemoved(e.slug)) groups[REMOVED_GROUP]?.push(e);
    else if (isFrontier(e.slug)) groups[FRONTIER_GROUP]?.push(e);
    else if (e.slug.startsWith("guides/")) groups.Guides?.push(e);
    else if (e.slug.startsWith("reference/")) groups.Reference?.push(e);
    else groups["Getting Started & Overview"]?.push(e);
  }
  const lines = [
    `# Shipwright v${VERSION}: self-hosted autonomous software factory`,
    "",
    `> Shipwright takes a GitHub issue to a tested, reviewed pull request with a record of what was checked. TypeScript on Bun, ${commandCount()} CLI commands. It also ships standalone verification commands: Z3 proofs of specs and safety rules, CVE checks, independent Rust and Lean 4 proof checking, compiled-binary audits, and a seccomp sandbox. It speaks MCP and A2A v1.0.`,
    "",
    `- Full documentation corpus: ${SITE_BASE}/llms-full.txt`,
    `- A2A v1.0 Agent Card: /.well-known/agent-card.json (JSON-RPC endpoint: POST /a2a)`,
    "",
  ];
  for (const [label, list] of Object.entries(groups)) {
    if (!list.length) continue;
    lines.push(`## ${label}`, "");
    for (const e of list) {
      lines.push(`- [${e.title}](${e.url})${e.description ? `: ${e.description}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderFull(entries: readonly DocEntry[]): string {
  const sections = [
    "# Shipwright — Complete Documentation Corpus (llms-full.txt)",
    "",
    ...entries
      .filter((e) => !isRemoved(e.slug))
      .flatMap((e) => [`---`, `# ${e.title}`, `URL: ${e.url}`, "", e.body, ""]),
  ];
  if (existsSync(CLI_REFERENCE)) {
    sections.push(
      "---",
      "# Auto-Generated TypeScript CLI Reference",
      "",
      readFileSync(CLI_REFERENCE, "utf8").trim(),
      "",
    );
  }
  return sections.join("\n");
}

const entries = loadEntries();
const outputs = [
  { path: join(PUBLIC_DIR, "llms.txt"), text: renderIndex(entries) },
  { path: join(PUBLIC_DIR, "llms-full.txt"), text: renderFull(entries) },
];
if (Bun.argv.includes("--check")) {
  const stale = outputs.filter(
    (o) => !existsSync(o.path) || readFileSync(o.path, "utf8") !== o.text,
  );
  for (const o of stale) {
    console.error(`${relative(REPO_ROOT, o.path)} is stale. Run: bun run docs:gen`);
  }
  if (stale.length > 0) process.exit(1);
} else {
  for (const o of outputs) writeFileSync(o.path, o.text, "utf8");
  console.log(
    `llms.txt ok — indexed ${entries.length} docs pages into website/public/llms.txt & llms-full.txt`,
  );
}
