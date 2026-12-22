/**
 * Wave E4: `shipwright immune` application use case.
 * Scans repository architectural entropy, mines AGENTS.md prose rules into
 * executable ast-grep rules + test YAML, and emits diff-verify refactor plans.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  computeArchitecturalEntropy,
  type FileSizeSample,
  mineProseRulesToAstGrep,
  synthesizeAstGrepRule,
} from "../domain/immune-system";

export interface ImmuneIO {
  out(text: string): void;
  err(text: string): void;
}

export type ImmuneSubcommand = "entropy" | "scan" | "synthesize-rule" | "help";

export interface ImmuneArgs {
  readonly sub: ImmuneSubcommand;
  readonly file: string;
  readonly id?: string;
  readonly pattern?: string;
  readonly message?: string;
  readonly valid?: string;
  readonly invalid?: string;
  readonly outRule?: string;
  readonly outTest?: string;
  readonly json: boolean;
}

const HELP_TEXT = [
  "Usage: shipwright immune <entropy|scan|synthesize-rule> [options]",
  "",
  "Anti-Entropy Architectural Immune System — mines prose rules into ast-grep",
  "rules + test suites and schedules diff-verify-gated refactoring plans.",
  "",
  "Options:",
  "  --file <path>      Prose rules file for scan (default: AGENTS.md)",
  "  --id <rule-id>     Rule ID for synthesize-rule",
  "  --pattern <pat>    ast-grep pattern for synthesize-rule",
  "  --message <msg>    Rule violation message",
  "  --valid <code>     Valid code sample for rule test",
  "  --invalid <code>   Invalid code sample for rule test",
  "  --out-rule <path>  Write generated ast-grep rule YAML",
  "  --out-test <path>  Write generated ast-grep test YAML",
  "  --json             Emit machine-readable JSON output",
].join("\n");

function subFor(first: string | undefined): ImmuneSubcommand {
  if (first === "entropy" || first === "scan" || first === "synthesize-rule") return first;
  if (first === "--help" || first === "-h" || first === "help" || !first) return "help";
  return "entropy";
}

export function parseImmuneArgs(argv: readonly string[]): ImmuneArgs {
  const first = argv[0];
  const sub: ImmuneSubcommand = subFor(first);
  const rest = first === sub ? argv.slice(1) : argv;
  let file = "AGENTS.md";
  let id: string | undefined;
  let pattern: string | undefined;
  let message: string | undefined;
  let valid: string | undefined;
  let invalid: string | undefined;
  let outRule: string | undefined;
  let outTest: string | undefined;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--file" && rest[i + 1]) file = rest[++i] ?? file;
    else if (a === "--id" && rest[i + 1]) id = rest[++i];
    else if (a === "--pattern" && rest[i + 1]) pattern = rest[++i];
    else if (a === "--message" && rest[i + 1]) message = rest[++i];
    else if (a === "--valid" && rest[i + 1]) valid = rest[++i];
    else if (a === "--invalid" && rest[i + 1]) invalid = rest[++i];
    else if (a === "--out-rule" && rest[i + 1]) outRule = rest[++i];
    else if (a === "--out-test" && rest[i + 1]) outTest = rest[++i];
  }
  return { sub, file, id, pattern, message, valid, invalid, outRule, outTest, json };
}

async function sampleRepoFileSizes(ws: WorkspaceStore): Promise<FileSizeSample[]> {
  const listed = await ws.run(["git", "ls-files", "src", "dashboard"]);
  if (listed.exitCode !== 0) return [];
  const tsFiles = listed.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"));
  if (tsFiles.length === 0) return [];
  const counted = await ws.run(["wc", "-l", ...tsFiles.slice(0, 400)]);
  if (counted.exitCode !== 0) return [];
  const samples: FileSizeSample[] = [];
  for (const line of counted.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\S.*)$/.exec(line);
    if (m?.[1] && m[2] && m[2] !== "total") {
      samples.push({ path: m[2], lines: Number(m[1]) });
    }
  }
  return samples;
}

async function handleSynthesize(
  args: ImmuneArgs,
  ws: WorkspaceStore,
  io: ImmuneIO,
): Promise<number> {
  if (!args.id || !args.pattern || !args.message) {
    io.err("synthesize-rule requires --id, --pattern, and --message\n");
    return 1;
  }
  const rule = synthesizeAstGrepRule({
    id: args.id,
    pattern: args.pattern,
    message: args.message,
    validCases: [args.valid ?? "const ok = true;"],
    invalidCases: [args.invalid ?? args.pattern.replace(/\$[A-Z0-9_]+/g, "x")],
  });
  if (args.outRule) await ws.writeText(args.outRule, rule.ruleYaml);
  if (args.outTest) await ws.writeText(args.outTest, rule.testYaml);
  io.out(
    args.json ? `${JSON.stringify(rule, null, 2)}\n` : `${rule.ruleYaml}---\n${rule.testYaml}`,
  );
  return 0;
}

async function handleScan(args: ImmuneArgs, ws: WorkspaceStore, io: ImmuneIO): Promise<number> {
  const text = await ws.readText(args.file);
  if (text === null) {
    io.err(`✗ immune scan: cannot read ${args.file}\n`);
    return 1;
  }
  const rules = mineProseRulesToAstGrep(text);
  io.out(
    args.json
      ? `${JSON.stringify({ schema: 1, source: args.file, rules }, null, 2)}\n`
      : `Mined ${rules.length} executable ast-grep rule(s) from ${args.file}: ${rules.map((r) => r.id).join(", ")}\n`,
  );
  return 0;
}

export async function runImmune(
  argv: readonly string[],
  ws: WorkspaceStore,
  io: ImmuneIO,
): Promise<number> {
  const args = parseImmuneArgs(argv);
  if (args.sub === "help") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (args.sub === "synthesize-rule") return handleSynthesize(args, ws, io);
  if (args.sub === "scan") return handleScan(args, ws, io);
  const samples = await sampleRepoFileSizes(ws);
  if (samples.length === 0) {
    io.err("✗ immune entropy: no TypeScript files under src/ or dashboard/ to measure\n");
    return 1;
  }
  const report = computeArchitecturalEntropy(samples);
  io.out(
    args.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `Architectural Entropy: ${report.score}/100 (Grade ${report.grade}) — ${report.oversizedFiles}/${report.totalScanned} files >300 LOC; top hotspot: ${report.hotspots[0]?.path ?? "none"}\n`,
  );
  return 0;
}
