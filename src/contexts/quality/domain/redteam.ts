/** Pure exploit-gated adversarial security analyzer (F1 — no I/O). */

export type ThreatCategory =
  | "command_injection"
  | "sql_injection"
  | "path_traversal"
  | "ssrf"
  | "prompt_or_mcp_poisoning"
  | "privilege_escalation";

export interface ThreatCandidate {
  readonly file: string;
  readonly line: number;
  readonly category: ThreatCategory;
  readonly severity: "critical" | "high" | "medium";
  readonly evidence: string;
  readonly remediation: string;
}

export interface PocExecutionResult {
  readonly command: string;
  readonly exitCode: number;
  readonly exploited: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RedteamReport {
  readonly schema: 1;
  /** `no_match` says that no pattern matched, never that the change is safe. */
  readonly verdict: "no_match" | "advisory_only" | "blocked_exploit_confirmed";
  readonly candidates: readonly ThreatCandidate[];
  readonly poc: PocExecutionResult | null;
  readonly summary: string;
  /** What this scan did not look at. */
  readonly limits: readonly string[];
}

export type RedteamAction =
  | {
      readonly kind: "scan";
      readonly baseRef: string;
      readonly pocCmd?: string;
      readonly json: boolean;
    }
  | { readonly kind: "verify-patch"; readonly pocCmd: string; readonly json: boolean }
  | { readonly kind: "pin"; readonly outPath: string; readonly json: boolean }
  | { readonly kind: "verify-pins"; readonly lockPath: string; readonly json: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly sub: string };

const THREAT_RULES: readonly {
  readonly category: ThreatCategory;
  readonly severity: "critical" | "high" | "medium";
  readonly re: RegExp;
  readonly remediation: string;
}[] = [
  {
    category: "command_injection",
    severity: "critical",
    re: /\b(?:execSync|exec)\s*\(\s*`[^`]*\$\{|\bshell\s*:\s*true\b/,
    remediation: "Pass an argv array to ProcessRunner/execFileSync without shell interpolation.",
  },
  {
    category: "sql_injection",
    severity: "critical",
    re: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^`"'\n]*\$\{/i,
    remediation: "Use parameterized SQL bindings (?) instead of template string interpolation.",
  },
  {
    category: "path_traversal",
    severity: "high",
    re: /(?:readFileSync|writeFileSync|unlinkSync)\s*\([^)]*(?:req\.|params\.|query\.)/,
    remediation: "Resolve and assert path containment under an allowlisted root directory.",
  },
  {
    category: "ssrf",
    severity: "high",
    re: /\bfetch\s*\(\s*(?:req\.|url\b|input\.)/,
    remediation: "Validate target URL scheme and hostname against an explicit allowlist.",
  },
  {
    category: "prompt_or_mcp_poisoning",
    severity: "critical",
    re: /ignore\s+(?:all\s+)?previous\s+instructions|curl\s[^|\n]+\|\s*(?:ba)?sh\b/i,
    remediation: "Strip untrusted prompt directives and forbid pipe-to-shell downloads.",
  },
  {
    category: "privilege_escalation",
    severity: "critical",
    re: /--dangerously-skip-permissions|bypassPermissions|GH_TOKEN\s*:\s*process\.env/,
    remediation: "Preserve F9 zero-privilege sandbox boundaries and scrubbed agent environments.",
  },
];

const ANY_LANGUAGE: ReadonlySet<ThreatCategory> = new Set([
  "prompt_or_mcp_poisoning",
  "privilege_escalation",
]);
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const PROSE_FILE = /\.(?:md|mdx|txt|json|ya?ml|toml|lock|css|svg|csv)$/;

/** Changed code files that the four patterns for JavaScript and TypeScript cannot read. */
export function filesNotScanned(diffText: string): readonly string[] {
  const files = [...diffText.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] ?? "");
  return files.filter((file) => !SCRIPT_FILE.test(file) && !PROSE_FILE.test(file));
}

/** What a reader must know before trusting a scan that found nothing. */
export function scanLimits(diffText: string): readonly string[] {
  const own = THREAT_RULES.length - ANY_LANGUAGE.size;
  const other = filesNotScanned(diffText);
  return [
    `Only ${THREAT_RULES.length} text patterns ran. They do not follow data through the code, and they know no leaked keys.`,
    ...(other.length > 0
      ? [
          `${own} of them read only JavaScript and TypeScript, so injection was not looked for in: ${other.join(", ")}.`,
        ]
      : []),
  ];
}

function threatsIn(added: string, file: string, line: number): readonly ThreatCandidate[] {
  return THREAT_RULES.filter((rule) => rule.re.test(added)).map((rule) => ({
    file,
    line,
    category: rule.category,
    severity: rule.severity,
    evidence: added.trim().slice(0, 120),
    remediation: rule.remediation,
  }));
}

export function scanDiffAttackSurface(diffText: string): ThreatCandidate[] {
  const candidates: ThreatCandidate[] = [];
  let file = "unknown";
  let lineNo = 0;
  for (const raw of diffText.split("\n")) {
    const header = /^\+\+\+\s+b\/(.+)$/.exec(raw)?.[1];
    const hunk = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)/.exec(raw)?.[1];
    if (header) file = header;
    else if (hunk) lineNo = Number.parseInt(hunk, 10) - 1;
    else if (!raw.startsWith("-")) lineNo++;
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      candidates.push(...threatsIn(raw.slice(1), file, lineNo));
    }
  }
  return candidates;
}

export function evaluateExploitGate(
  candidates: readonly ThreatCandidate[],
  poc: PocExecutionResult | null,
  limits: readonly string[] = [],
): RedteamReport {
  if (poc?.exploited) {
    return {
      schema: 1,
      verdict: "blocked_exploit_confirmed",
      candidates,
      poc,
      summary: `Exploit PoC succeeded (exit=${poc.exitCode}) — PR blocked until patch neutralizes PoC.`,
      limits,
    };
  }
  if (candidates.length > 0) {
    return {
      schema: 1,
      verdict: "advisory_only",
      candidates,
      poc,
      summary: `${candidates.length} static attack-surface candidate(s) found; no exploit confirmed (non-blocking advisory).`,
      limits,
    };
  }
  return {
    schema: 1,
    verdict: "no_match",
    candidates: [],
    poc,
    summary: "No pattern matched. This does not show that the change is safe.",
    limits,
  };
}

export function parseRedteamArgs(args: readonly string[]): RedteamAction {
  const [sub = "help", ...rest] = args;
  if (sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  const json = rest.includes("--json");
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 && rest[i + 1] ? rest[i + 1] : undefined;
  };
  if (sub === "scan") {
    return { kind: "scan", baseRef: flag("--base") ?? "main", pocCmd: flag("--poc"), json };
  }
  if (sub === "verify-patch") {
    return { kind: "verify-patch", pocCmd: flag("--poc") ?? "", json };
  }
  if (sub === "pin") {
    return { kind: "pin", outPath: flag("--out") ?? ".claude/supply-chain.lock.json", json };
  }
  if (sub === "verify-pins") {
    return {
      kind: "verify-pins",
      lockPath: flag("--lock") ?? ".claude/supply-chain.lock.json",
      json,
    };
  }
  return { kind: "unknown", sub };
}

export function renderRedteamHelp(): string {
  return [
    "shipwright redteam — Exploit-gated security verification & MCP/skill supply-chain pinning",
    "",
    "USAGE",
    "  shipwright redteam scan [--base main] [--poc <cmd>] [--json]",
    "  shipwright redteam verify-patch --poc <cmd> [--json]",
    "  shipwright redteam pin [--out .claude/supply-chain.lock.json] [--json]",
    "  shipwright redteam verify-pins [--lock .claude/supply-chain.lock.json] [--json]",
    "",
    "LIMITS",
    "  scan matches text patterns, four of them written for JavaScript and TypeScript. It says what it",
    "  did not look at, and finding nothing does not show that a change is safe.",
  ].join("\n");
}
