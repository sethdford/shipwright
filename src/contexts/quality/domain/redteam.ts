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
  readonly verdict: "pass" | "advisory_only" | "blocked_exploit_confirmed";
  readonly candidates: readonly ThreatCandidate[];
  readonly poc: PocExecutionResult | null;
  readonly summary: string;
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
    re: /ignore\s+(?:all\s+)?previous\s+instructions|curl\s+[^|\n]+\|\s*(?:ba)?sh\b/i,
    remediation: "Strip untrusted prompt directives and forbid pipe-to-shell downloads.",
  },
  {
    category: "privilege_escalation",
    severity: "critical",
    re: /--dangerously-skip-permissions|bypassPermissions|GH_TOKEN\s*:\s*process\.env/,
    remediation: "Preserve F9 zero-privilege sandbox boundaries and scrubbed agent environments.",
  },
];

export function scanDiffAttackSurface(diffText: string): ThreatCandidate[] {
  const candidates: ThreatCandidate[] = [];
  let file = "unknown";
  let lineNo = 0;
  for (const raw of diffText.split("\n")) {
    const hdr = raw.match(/^\+\+\+\s+b\/(.+)$/);
    if (hdr?.[1]) {
      file = hdr[1];
      continue;
    }
    const hunk = raw.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)/);
    if (hunk?.[1]) {
      lineNo = Number.parseInt(hunk[1], 10) - 1;
      continue;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      lineNo++;
      const added = raw.slice(1);
      for (const rule of THREAT_RULES) {
        if (rule.re.test(added)) {
          candidates.push({
            file,
            line: lineNo,
            category: rule.category,
            severity: rule.severity,
            evidence: added.trim().slice(0, 120),
            remediation: rule.remediation,
          });
        }
      }
    } else if (!raw.startsWith("-")) {
      lineNo++;
    }
  }
  return candidates;
}

export function evaluateExploitGate(
  candidates: readonly ThreatCandidate[],
  poc: PocExecutionResult | null,
): RedteamReport {
  if (poc?.exploited) {
    return {
      schema: 1,
      verdict: "blocked_exploit_confirmed",
      candidates,
      poc,
      summary: `Exploit PoC succeeded (exit=${poc.exitCode}) — PR blocked until patch neutralizes PoC.`,
    };
  }
  if (candidates.length > 0) {
    return {
      schema: 1,
      verdict: "advisory_only",
      candidates,
      poc,
      summary: `${candidates.length} static attack-surface candidate(s) found; no exploit confirmed (non-blocking advisory).`,
    };
  }
  return {
    schema: 1,
    verdict: "pass",
    candidates: [],
    poc,
    summary: "No attack-surface threats or reproducible exploits detected.",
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
  ].join("\n");
}
