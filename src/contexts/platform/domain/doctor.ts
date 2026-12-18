/** Pure domain logic for `shipwright doctor`. */

export interface DoctorArgs {
  readonly version: boolean;
  readonly help: boolean;
  readonly skipPlatformScan: boolean;
  readonly intelligenceOnly: boolean;
  readonly fix: boolean;
  readonly fixDry: boolean;
}

export interface DoctorCounts {
  pass: number;
  warn: number;
  fail: number;
}

export interface CheckVerdict {
  readonly status: "pass" | "warn" | "fail" | "info";
  readonly message: string;
  readonly hints?: readonly string[];
}

export function parseDoctorArgs(args: readonly string[]): DoctorArgs {
  let version = false;
  let help = false;
  let skipPlatformScan = false;
  let intelligenceOnly = false;
  let fix = false;
  let fixDry = false;
  for (const arg of args) {
    if (arg === "--version" || arg === "-V") version = true;
    else if (arg === "--help" || arg === "-h" || arg === "help") help = true;
    else if (arg === "--skip-platform-scan") skipPlatformScan = true;
    else if (arg === "--intelligence") intelligenceOnly = true;
    else if (arg === "--fix") fix = true;
    else if (arg === "--fix-dry") {
      fixDry = true;
      fix = true;
    }
  }
  return { version, help, skipPlatformScan, intelligenceOnly, fix, fixDry };
}

export function evaluateTmuxVersion(raw: string): CheckVerdict {
  const ver = raw.match(/([0-9]+\.[0-9a-z]+)/)?.[1] ?? "0.0";
  const parts = ver.split(".");
  const major = Number.parseInt(parts[0] ?? "0", 10) || 0;
  const minor = Number.parseInt((parts[1] ?? "0").replace(/[^0-9]/g, ""), 10) || 0;
  if (major >= 4 || (major >= 3 && minor >= 3)) {
    return {
      status: "pass",
      message: `tmux ${ver} (all features: passthrough, popups, extended-keys)`,
    };
  }
  if (major >= 3 && minor >= 2) {
    return { status: "warn", message: `tmux ${ver} — 3.3+ recommended for allow-passthrough` };
  }
  return { status: "warn", message: `tmux ${ver} — 3.2+ required, 3.3+ recommended` };
}

export function evaluateNodeVersion(raw: string): CheckVerdict {
  const ver = raw.trim().replace(/^v/, "");
  const major = Number.parseInt(ver.split(".")[0] ?? "0", 10) || 0;
  if (major >= 20) return { status: "pass", message: `Node.js ${ver}` };
  return { status: "warn", message: `Node.js ${ver} — 20+ recommended` };
}

export function evaluateDiskSpaceGb(gb: number): CheckVerdict {
  if (gb >= 5) return { status: "pass", message: `Disk space: ${gb}GB free` };
  if (gb >= 1) return { status: "warn", message: `Disk space: ${gb}GB free — getting low` };
  return {
    status: "fail",
    message: `Disk space: ${gb}GB free — less than 1GB available`,
    hints: ["Free up disk space to avoid pipeline failures"],
  };
}

export function evaluateTerm(term: string): CheckVerdict {
  if (term.includes("256color") || term === "xterm-kitty" || term === "tmux-256color") {
    return { status: "pass", message: `TERM=${term} (256 colors)` };
  }
  if (!term) return { status: "warn", message: "TERM not set — colors may not display correctly" };
  return {
    status: "warn",
    message: `TERM=${term} — 256color variant recommended for full theme support`,
    hints: ["export TERM=xterm-256color"],
  };
}

const TERMINAL_VERDICTS: Readonly<Record<string, CheckVerdict>> = {
  "iTerm.app": {
    status: "pass",
    message: "iTerm2 — full support (true color, SGR mouse, focus events)",
  },
  iTerm2: {
    status: "pass",
    message: "iTerm2 — full support (true color, SGR mouse, focus events)",
  },
  Apple_Terminal: {
    status: "warn",
    message: "Terminal.app — limited support",
    hints: [
      "No true color (256 colors only), no SGR extended mouse.",
      "Recommended: use iTerm2 or WezTerm for best experience.",
    ],
  },
  WezTerm: {
    status: "pass",
    message: "WezTerm — full support (true color, SGR mouse, focus events)",
  },
  vscode: {
    status: "warn",
    message: "VS Code integrated terminal",
    hints: ["Some pane border features may not render correctly."],
  },
  Ghostty: { status: "pass", message: "Ghostty — full support (true color, SGR mouse)" },
  Alacritty: { status: "pass", message: "Alacritty — full support (true color, SGR mouse)" },
  kitty: { status: "pass", message: "kitty — full support (true color, extended keyboard)" },
};

export function evaluateTerminalProgram(termProgram: string, parentTerm?: string): CheckVerdict {
  if (termProgram === "tmux") {
    return {
      status: "pass",
      message: `Running inside tmux — parent terminal: ${parentTerm || "unknown"}`,
    };
  }
  return (
    TERMINAL_VERDICTS[termProgram] ?? {
      status: "info",
      message: `Terminal: ${termProgram || "unknown"}`,
    }
  );
}

export function parseGitHubOwnerRepo(remoteUrl: string): { owner: string; repo: string } | null {
  const m = remoteUrl.trim().match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  if (!m?.[1] || !m[2]) return null;
  return { owner: m[1], repo: m[2] };
}

export function isValidJson(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

export function parseDaemonIntelligence(raw: string): { intel: string; composer: string } {
  try {
    const obj = JSON.parse(raw) as {
      intelligence?: { enabled?: unknown; composer_enabled?: unknown };
    };
    const intel =
      obj.intelligence?.enabled !== undefined ? String(obj.intelligence.enabled) : "auto";
    const composer =
      obj.intelligence?.composer_enabled !== undefined
        ? String(obj.intelligence.composer_enabled)
        : "auto";
    return { intel, composer };
  } catch {
    return { intel: "auto", composer: "auto" };
  }
}

export function parseAdaptiveSamples(raw: string): number {
  try {
    const obj = JSON.parse(raw) as { models?: Array<{ samples?: unknown }> };
    if (!Array.isArray(obj.models)) return 0;
    return obj.models.reduce((sum, m) => sum + (typeof m.samples === "number" ? m.samples : 0), 0);
  } catch {
    return 0;
  }
}

export function parseTrackerConfig(raw: string): {
  readonly provider: string;
  readonly linearKey: string;
  readonly jiraUrl: string;
  readonly jiraToken: string;
} | null {
  try {
    const obj = JSON.parse(raw) as {
      provider?: unknown;
      linear?: { api_key?: unknown };
      jira?: { base_url?: unknown; api_token?: unknown };
    };
    return {
      provider: typeof obj.provider === "string" ? obj.provider : "none",
      linearKey: typeof obj.linear?.api_key === "string" ? obj.linear.api_key : "",
      jiraUrl: typeof obj.jira?.base_url === "string" ? obj.jira.base_url : "",
      jiraToken: typeof obj.jira?.api_token === "string" ? obj.jira.api_token : "",
    };
  } catch {
    return null;
  }
}

export function parseHeartbeatCounts(
  rawFiles: readonly string[],
  nowEpoch: number,
): { active: number; stale: number } {
  let active = 0;
  let stale = 0;
  for (const raw of rawFiles) {
    try {
      const obj = JSON.parse(raw) as { updated_at?: unknown };
      if (typeof obj.updated_at !== "string" || !obj.updated_at) continue;
      const ms = Date.parse(obj.updated_at);
      if (Number.isNaN(ms)) continue;
      const age = nowEpoch - Math.floor(ms / 1000);
      if (age >= 120) stale++;
      else active++;
    } catch {
      // Ignore corrupt heartbeat entry
    }
  }
  return { active, stale };
}

export function formatDoctorEventJsonl(
  nowIso: string,
  type: string,
  fields: Readonly<Record<string, string>>,
): string {
  return JSON.stringify({ ts: nowIso, type, ...fields });
}

export function renderDoctorSummary(counts: DoctorCounts): readonly string[] {
  const total = counts.pass + counts.warn + counts.fail;
  const lines = [
    "",
    "  ══════════════════════════════════════════",
    "",
    `  ${counts.pass} passed  ${counts.warn} warnings  ${counts.fail} failed  (${total} checks)`,
    "",
  ];
  if (counts.fail > 0) {
    lines.push("✗ Some checks failed. Fix the issues above and re-run shipwright doctor");
  } else if (counts.warn > 0) {
    lines.push("⚠ Setup mostly OK, but there are warnings above");
  } else {
    lines.push("✓ Everything looks good!");
  }
  lines.push("");
  return lines;
}
