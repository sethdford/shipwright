import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const ADR_FILE = /^(\d{4})-.+\.md$/;
const INDEX_LINK = /^\|\s*\[(\d{4})\]\(([^)]+)\)\s*\|[^|]*\|\s*([^|]+?)\s*\|/;
const DECISIONS_LINK = /\(adr\/([^)]+\.md)\)/g;
const STATUS_LINE = /^Status:\s*([a-z]+)/m;

export interface AdrRecord {
  readonly file: string;
  readonly number: string;
  readonly status: string;
}

export function parseAdrStatus(content: string): string | undefined {
  return STATUS_LINE.exec(content)?.[1];
}

export function listAdrFiles(adrDir: string): AdrRecord[] {
  return readdirSync(adrDir)
    .filter((f) => ADR_FILE.test(f))
    .sort()
    .map((file) => {
      const number = ADR_FILE.exec(file)?.[1] ?? "";
      const status = parseAdrStatus(readFileSync(join(adrDir, file), "utf8")) ?? "unknown";
      return { file, number, status };
    });
}

function parseReadmeEntries(readme: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of readme.split("\n")) {
    const match = INDEX_LINK.exec(line);
    if (!match) continue;
    const [, , file, status] = match;
    if (file && status) entries.set(file, status.trim().toLowerCase());
  }
  return entries;
}

function parseArchitectureLinks(architectureMd: string): Set<string> {
  const start = architectureMd.indexOf("\n## Decisions");
  const section = start === -1 ? architectureMd : architectureMd.slice(start);
  const links = new Set<string>();
  for (const match of section.matchAll(DECISIONS_LINK)) {
    const file = match[1];
    if (file) links.add(file);
  }
  return links;
}

export function adrIndexProblems(
  adrs: readonly AdrRecord[],
  readmeMd: string,
  architectureMd: string,
): string[] {
  const problems: string[] = [];
  const indexed = parseReadmeEntries(readmeMd);
  const archLinks = parseArchitectureLinks(architectureMd);
  const byFile = new Map(adrs.map((a) => [a.file, a]));

  for (const adr of adrs) {
    const readmeStatus = indexed.get(adr.file);
    if (!readmeStatus) {
      problems.push(`docs/adr/README.md is missing ${adr.file}.`);
    } else if (readmeStatus !== adr.status) {
      problems.push(
        `docs/adr/README.md lists ${adr.file} as '${readmeStatus}' but the ADR header says '${adr.status}'.`,
      );
    }
    if (!archLinks.has(adr.file)) {
      problems.push(`docs/architecture.md Decisions section is missing ${adr.file}.`);
    }
  }
  for (const file of indexed.keys()) {
    if (!byFile.has(file)) problems.push(`docs/adr/README.md links missing ADR file ${file}.`);
  }
  for (const file of archLinks) {
    if (!byFile.has(file)) {
      problems.push(`docs/architecture.md Decisions section links missing ADR file ${file}.`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const adrDir = join(ROOT, "docs/adr");
  const problems = adrIndexProblems(
    listAdrFiles(adrDir),
    await Bun.file(join(adrDir, "README.md")).text(),
    await Bun.file(join(ROOT, "docs/architecture.md")).text(),
  );
  for (const p of problems) console.error(`DOCS ${p}`);
  process.exit(problems.length ? 1 : 0);
}
