import type { LocalizedFile } from "./localize";
import type { TestLink } from "./tests-map";

export interface BriefInput {
  readonly located: readonly LocalizedFile[];
  readonly tests: ReadonlyMap<string, readonly TestLink[]>;
  readonly owners: ReadonlyMap<string, readonly string[]>;
  readonly stats: { readonly files: number; readonly symbols: number };
}

function locatedBlock(f: LocalizedFile, input: BriefInput): string[] {
  const why = f.why.length > 0 ? ` (${f.why.join("; ")})` : "";
  const lines = [`- ${f.path}${why}`];
  for (const s of f.symbols.slice(0, 4)) {
    const container = s.container ? `${s.container}.` : "";
    lines.push(`    ${s.line}: ${container}${s.name} — ${s.signature}`);
  }
  const tests = input.tests.get(f.path) ?? [];
  if (tests.length > 0)
    lines.push(
      `    tests: ${tests
        .slice(0, 3)
        .map((t) => t.path)
        .join(", ")}`,
    );
  const owners = input.owners.get(f.path) ?? [];
  if (owners.length > 0) lines.push(`    owners: ${owners.join(" ")}`);
  return lines;
}

/** The prompt section: where the task most likely lives, with tests and owners. */
export function renderBrief(input: BriefInput): string {
  if (input.located.length === 0) return "";
  const out = [
    "## Repository model",
    "",
    `Indexed ${input.stats.files} source files and ${input.stats.symbols} definitions. Most likely relevant to`,
    "this task, best first (a starting point from static analysis, not a verdict; check before you edit):",
    "",
  ];
  const src = input.located.filter((f) => !f.test);
  for (const f of src.slice(0, 8)) out.push(...locatedBlock(f, input));
  if (src.length === 0) out.push("- (nothing but tests matched)");
  return out.join("\n");
}
