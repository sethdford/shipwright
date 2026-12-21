import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const BASELINE_PATH = join(ROOT, "tools/arch/e2e-gate-baseline.json");

export interface E2eGateFinding {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

const REAL_GH_RE = /\bgh\s+(?:issue|pr)\s+(?:create|edit|comment|close)\b/;
const REAL_CLAUDE_RE = /\bclaude\b[^#\n]*\s-p\b/;
const REAL_API_RE = /\bapi\.(?:anthropic|github)\.com\b/;

const NON_EXEC_PREFIX_RE =
  /^\s*(?:grep|egrep|fgrep|rg|awk|sed|echo|printf|assert_[a-z_]+|print_test_[a-z_]+|fail|pass)\b/;
const HEREDOC_START_RE = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/;

function hasEnvGate(lines: readonly string[]): boolean {
  return lines.some((l) => !/^\s*#/.test(l) && /\bSHIPWRIGHT_E2E_REAL\b/.test(l));
}

function hasBinaryMock(source: string, bin: "gh" | "claude" | "curl"): boolean {
  const fnRe = new RegExp(`^\\s*(?:function\\s+)?${bin}\\s*\\(\\s*\\)`, "m");
  if (fnRe.test(source)) return true;
  const fileWriteRe = new RegExp(`(?:>|tee|install|chmod\\s+\\+x)[^\\n]*/${bin}(?:["'\\s;]|$)`);
  const pathPrependRe = /\bPATH=["']?[^"'\n]*\$PATH/;
  return fileWriteRe.test(source) && pathPrependRe.test(source);
}

function isSourceAssertionLine(line: string): boolean {
  if (/^\s*#/.test(line)) return true;
  if (NON_EXEC_PREFIX_RE.test(line)) return true;
  // Quoted pattern checks inside `if grep ...` or `if ! grep ...`
  if (/^\s*(?:if|elif|while)\s+!?\s*(?:grep|egrep|fgrep|rg)\b/.test(line)) return true;
  // Variable assignment holding a grep/awk/test pattern string, not executing the binary
  if (/^\s*(?:local\s+)?[A-Za-z_][A-Za-z0-9_]*=['"][^'"]*['"]\s*$/.test(line)) return true;
  return false;
}

function stripQuotedArgs(line: string): string {
  // Replace single-quoted literals so source-text strings like `grep 'gh issue create'` never trigger
  return line.replace(/'[^']*'/g, "''");
}

function matchRealService(
  line: string,
  mocks: { readonly gh: boolean; readonly claude: boolean; readonly curl: boolean },
): string | null {
  const code = stripQuotedArgs(line);
  if (!mocks.gh && REAL_GH_RE.test(code)) return "unguarded `gh issue|pr` write";
  if (!mocks.claude && REAL_CLAUDE_RE.test(code)) return "unguarded `claude -p` call";
  if (!mocks.curl && REAL_API_RE.test(code)) return "unguarded live API host reference";
  return null;
}

/** Scans one bash test suite for unguarded real-service invocations (W2-20, #8611). */
export function scanSuiteSource(file: string, source: string): readonly E2eGateFinding[] {
  const lines = source.split("\n");
  if (hasEnvGate(lines)) return [];

  const mocks = {
    gh: hasBinaryMock(source, "gh"),
    claude: hasBinaryMock(source, "claude"),
    curl: hasBinaryMock(source, "curl"),
  };

  const findings: E2eGateFinding[] = [];
  let heredocEnd: string | null = null;
  let inContinuationAssertion = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (heredocEnd !== null) {
      if (line.trim() === heredocEnd) heredocEnd = null;
      continue;
    }
    const hd = HEREDOC_START_RE.exec(line);
    if (hd?.[1] && !/^\s*#/.test(line)) {
      heredocEnd = hd[1];
    }
    const continues = /\\\s*$/.test(line);
    if (inContinuationAssertion || isSourceAssertionLine(line)) {
      inContinuationAssertion = continues;
      continue;
    }
    inContinuationAssertion = false;
    const reason = matchRealService(line, mocks);
    if (reason) findings.push({ file, line: i + 1, reason });
  }
  return findings;
}

function listTestSuites(dir: string, out: string[] = []): string[] {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, item.name);
    if (item.isDirectory()) listTestSuites(full, out);
    else if (item.name.endsWith("-test.sh")) out.push(full);
  }
  return out;
}

/** Scans all `scripts/*-test.sh` suites under `root`. */
export function scanAllSuites(root: string = ROOT): readonly E2eGateFinding[] {
  const findings: E2eGateFinding[] = [];
  for (const abs of listTestSuites(join(root, "scripts")).sort()) {
    const rel = relative(root, abs);
    findings.push(...scanSuiteSource(rel, readFileSync(abs, "utf8")));
  }
  return findings;
}

export function groupByFile(findings: readonly E2eGateFinding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.file] = (counts[f.file] ?? 0) + 1;
  return counts;
}

export function checkE2eGateRatchet(
  findings: readonly E2eGateFinding[],
  baseline: Readonly<Record<string, number>>,
): readonly string[] {
  const counts = groupByFile(findings);
  const violations: string[] = [];
  for (const [file, count] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) {
      const first = findings.find((f) => f.file === file);
      violations.push(
        `E2E-GATE ${file}:${first?.line ?? 1} — ${first?.reason ?? "real-service call"} (${count} > baseline ${allowed}). gate this suite on SHIPWRIGHT_E2E_REAL=1 or mock its binaries`,
      );
    }
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const current = counts[file] ?? 0;
    if (current < allowed) {
      violations.push(
        `E2E-GATE tighten baseline for ${file} from ${allowed} to ${current} (run: bun tools/arch/e2e-gate.ts --write-baseline)`,
      );
    }
  }
  return violations;
}

if (import.meta.main) {
  const writeBaseline = process.argv.includes("--write-baseline");
  const findings = scanAllSuites();
  const counts = groupByFile(findings);

  if (writeBaseline) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(counts, null, 2)}\n`);
    const suites = Object.keys(counts);
    console.log(
      `baseline: ${suites.length} finding${suites.length === 1 ? "" : "s"} (${suites.join(", ") || "none"})`,
    );
    process.exit(0);
  }

  const baseline = existsSync(BASELINE_PATH)
    ? (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>)
    : {};
  const violations = checkE2eGateRatchet(findings, baseline);
  if (violations.length > 0) {
    for (const v of violations) console.error(`ARCH ${v}`);
    process.exit(1);
  }
}
