/**
 * Wave E4: Anti-Entropy Architectural Immune System.
 * Pure domain logic — mines recurring failures & AGENTS.md prose constraints into
 * executable ast-grep rules + test cases, and computes repository architectural
 * entropy scores to schedule diff-verify-gated refactoring plans.
 */

export interface AstGrepRuleInput {
  readonly id: string;
  readonly language?: "TypeScript" | "JavaScript" | "Bash";
  readonly severity?: "error" | "warning";
  readonly message: string;
  readonly pattern: string;
  readonly validCases: readonly string[];
  readonly invalidCases: readonly string[];
}

export interface SynthesizedAstGrepRule {
  readonly id: string;
  readonly language: "TypeScript" | "JavaScript" | "Bash";
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly pattern: string;
  readonly validCases: readonly string[];
  readonly invalidCases: readonly string[];
  readonly ruleYaml: string;
  readonly testYaml: string;
}

export interface FileSizeSample {
  readonly path: string;
  readonly lines: number;
  readonly oversizedFunctions?: number;
}

export interface FileEntropyHotspot {
  readonly path: string;
  readonly lines: number;
  readonly overLimitBy: number;
  readonly entropyPoints: number;
  readonly recommendedAction: string;
}

export interface EntropyReport {
  readonly schema: 1;
  readonly score: number;
  readonly grade: "A" | "B" | "C" | "D";
  readonly totalScanned: number;
  readonly oversizedFiles: number;
  readonly hotspots: readonly FileEntropyHotspot[];
  readonly refactorPlan: readonly string[];
}

function yamlList(items: readonly string[]): string {
  return items.map((item) => `  - ${JSON.stringify(item)}`).join("\n");
}

export function synthesizeAstGrepRule(input: AstGrepRuleInput): SynthesizedAstGrepRule {
  const id = input.id.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
  const language = input.language ?? "TypeScript";
  const severity = input.severity ?? "error";
  const ruleYaml = [
    `id: ${id}`,
    `language: ${language}`,
    `severity: ${severity}`,
    `message: ${JSON.stringify(input.message)}`,
    "rule:",
    `  pattern: ${JSON.stringify(input.pattern)}`,
    "",
  ].join("\n");
  const testYaml = [
    `id: ${id}`,
    "valid:",
    yamlList(input.validCases),
    "invalid:",
    yamlList(input.invalidCases),
    "",
  ].join("\n");
  return {
    id,
    language,
    severity,
    message: input.message,
    pattern: input.pattern,
    validCases: input.validCases,
    invalidCases: input.invalidCases,
    ruleYaml,
    testYaml,
  };
}

interface ProsePatternSpec {
  readonly match: RegExp;
  readonly input: AstGrepRuleInput;
}

const PROSE_RULE_CATALOG: readonly ProsePatternSpec[] = [
  {
    match: /\bno\s+`?eval`?\b|eval\(/i,
    input: {
      id: "immune-no-dynamic-eval",
      language: "TypeScript",
      severity: "error",
      message: "Disallowed dynamic eval() call — use static dispatch or pure parsers (F5).",
      pattern: "eval($ARG)",
      validCases: ["JSON.parse(input)"],
      invalidCases: ["eval(userInput)"],
    },
  },
  {
    match: /innerHTML|dangerouslySetInnerHTML|XSS/i,
    input: {
      id: "immune-no-raw-innerhtml",
      language: "TypeScript",
      severity: "error",
      message: "Avoid raw innerHTML assignment — use textContent or escaped DOM builders.",
      pattern: "$EL.innerHTML = $VAL",
      validCases: ["el.textContent = label;"],
      invalidCases: ["el.innerHTML = untrustedHtml;"],
    },
  },
  {
    match: /pure logic|domain|F1/i,
    input: {
      id: "immune-no-domain-random",
      language: "TypeScript",
      severity: "error",
      message:
        "Pure domain logic must be deterministic — inject RNG via port instead of Math.random().",
      pattern: "Math.random()",
      validCases: ["const id = hashSeed(seed);"],
      invalidCases: ["const id = Math.random();"],
    },
  },
  {
    match: /process\.env|Bun\.env|createTestEnv/i,
    input: {
      id: "immune-no-raw-env-in-domain",
      language: "TypeScript",
      severity: "error",
      message: "Inject configuration via ports instead of reading process.env directly (F5/F8).",
      pattern: "process.env.$KEY",
      validCases: ["const port = opts.port;"],
      invalidCases: ["const port = process.env.PORT;"],
    },
  },
  {
    match: /execSync|shell command string/i,
    input: {
      id: "immune-no-shell-execsync",
      language: "TypeScript",
      severity: "error",
      message:
        "Use argv-based ProcessRunner/execFileSync instead of shell string execSync (#8534).",
      pattern: "execSync($CMD)",
      validCases: ['execFileSync("git", ["status"]);'],
      invalidCases: ['execSync("git status " + branch);'],
    },
  },
];

export function mineProseRulesToAstGrep(markdownText: string): SynthesizedAstGrepRule[] {
  const out: SynthesizedAstGrepRule[] = [];
  for (const spec of PROSE_RULE_CATALOG) {
    if (spec.match.test(markdownText)) {
      out.push(synthesizeAstGrepRule(spec.input));
    }
  }
  return out;
}

function classifyHotspot(sample: FileSizeSample, maxLines: number): FileEntropyHotspot | null {
  const overLimitBy = Math.max(0, sample.lines - maxLines);
  const fnPenalty = (sample.oversizedFunctions ?? 0) * 15;
  if (overLimitBy === 0 && fnPenalty === 0) return null;
  const entropyPoints = Math.min(100, Math.round(overLimitBy / 15) + fnPenalty);
  const action =
    sample.lines > 1000
      ? `Extract route/service modules from ${sample.path} under shipwright diff-verify`
      : `Split ${sample.path} below ${maxLines} LOC (F7) with unit test preservation`;
  return {
    path: sample.path,
    lines: sample.lines,
    overLimitBy,
    entropyPoints,
    recommendedAction: action,
  };
}

function gradeFor(score: number): EntropyReport["grade"] {
  if (score <= 15) return "A";
  if (score <= 35) return "B";
  if (score <= 60) return "C";
  return "D";
}

export function computeArchitecturalEntropy(
  samples: readonly FileSizeSample[],
  maxLines = 300,
): EntropyReport {
  const hotspots = samples
    .map((s) => classifyHotspot(s, maxLines))
    .filter((h): h is FileEntropyHotspot => h !== null)
    .sort((a, b) => b.entropyPoints - a.entropyPoints || b.lines - a.lines);
  const oversizedFiles = hotspots.length;
  const ratio = samples.length > 0 ? oversizedFiles / samples.length : 0;
  const tailWeight = hotspots.slice(0, 5).reduce((sum, h) => sum + h.entropyPoints, 0) / 5;
  const score = Math.min(100, Math.round(ratio * 60 + tailWeight * 0.4));
  const grade: EntropyReport["grade"] = gradeFor(score);
  return {
    schema: 1,
    score,
    grade,
    totalScanned: samples.length,
    oversizedFiles,
    hotspots: hotspots.slice(0, 10),
    refactorPlan: hotspots.slice(0, 5).map((h) => h.recommendedAction),
  };
}
