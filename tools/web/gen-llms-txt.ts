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
    else if (name.endsWith(".mdx") || name.endsWith(".md")) out.push(full);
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
    "v7.0 Zero-Human-Review & Frontier": [],
    Guides: [],
    Reference: [],
    "Getting Started & Overview": [],
  };
  const frontierSlugs = new Set([
    "guides/v7-zero-human-review",
    "guides/formal-verification",
    "guides/v6-safeguards",
    "guides/trust-and-attestations",
    "guides/verification-frontier",
    "guides/adversarial-redteam",
    "guides/self-evolving-factory",
    "guides/a2a-protocol",
  ]);
  for (const e of entries) {
    if (frontierSlugs.has(e.slug)) groups["v7.0 Zero-Human-Review & Frontier"]?.push(e);
    else if (e.slug.startsWith("guides/")) groups.Guides?.push(e);
    else if (e.slug.startsWith("reference/")) groups.Reference?.push(e);
    else groups["Getting Started & Overview"]?.push(e);
  }
  const lines = [
    "# Shipwright v7.0 — Zero-Human-Code-Review, Proof-Carrying Autonomous Software Factory",
    "",
    "> Self-hosted, proof-carrying autonomous engineering platform in strict TypeScript on Bun (118+ CLI commands across 11 DDD contexts) with live Z3 6/6 theorems (including PCC-001), Intent-to-Formal-Spec Z3 unsat-core compiler, SatisFix 100% requirement traceability, Review-by-Exception policy, differential Shadow-Twin replay, <250-LOC PCC merge kernel, progressive canary auto-invariant rollback, PatchGuard 10-CVE symbolic verifier, BFT-SpecGuard, SLSA/Sigstore ProofReceipts, M1 SQLite / M3 Postgres 16 durability, native MCP, and A2A v1.0.",
    "",
    `- Full documentation corpus: ${SITE_BASE}/llms-full.txt`,
    `- A2A v1.0 Agent Card: /.well-known/agent.json (JSON-RPC endpoint: POST /a2a)`,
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
    ...entries.flatMap((e) => [`---`, `# ${e.title}`, `URL: ${e.url}`, "", e.body, ""]),
  ];
  const cliRefPath = join(REPO_ROOT, "docs", "reference", "cli.md");
  if (existsSync(cliRefPath)) {
    sections.push(
      "---",
      "# Auto-Generated TypeScript CLI Reference",
      "",
      readFileSync(cliRefPath, "utf8").trim(),
      "",
    );
  }
  return sections.join("\n");
}

const entries = loadEntries();
writeFileSync(join(PUBLIC_DIR, "llms.txt"), renderIndex(entries), "utf8");
writeFileSync(join(PUBLIC_DIR, "llms-full.txt"), renderFull(entries), "utf8");
console.log(
  `llms.txt ok — indexed ${entries.length} docs pages into website/public/llms.txt & llms-full.txt`,
);
