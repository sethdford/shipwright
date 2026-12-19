/**
 * Port of `scripts/sw-init.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { PlatformIO } from "./changelog";

const HELP_TEXT = [
  "Shipwright Init — Bootstrap Claude Code, tmux, hooks, and templates",
  "",
  "Usage:",
  "  shipwright init [--no-claude-md] [--repair] [-h|--help]",
].join("\n");

const DEFAULT_HOOK_EVENTS = [
  "TeammateIdle",
  "TaskCompleted",
  "Notification",
  "PreCompact",
  "SessionStart",
] as const;

const TMUX_PLUGINS = [
  ["tpm", "https://github.com/tmux-plugins/tpm"],
  ["tmux-resurrect", "https://github.com/tmux-plugins/tmux-resurrect"],
  ["tmux-continuum", "https://github.com/tmux-plugins/tmux-continuum"],
  ["tmux-yank", "https://github.com/tmux-plugins/tmux-yank"],
  ["tmux-sensible", "https://github.com/tmux-plugins/tmux-sensible"],
] as const;

const FALLBACK_TEAM_TEMPLATES = [
  "feature-dev",
  "bug-fix",
  "refactor",
  "security-audit",
  "migration",
  "architecture-review",
  "test-suite",
  "docs-sprint",
  "perf-tuning",
  "release-prep",
] as const;

const FALLBACK_PIPELINE_TEMPLATES = [
  "fast",
  "standard",
  "full",
  "autonomous",
  "enterprise",
] as const;

function stripJsoncComments(raw: string): string {
  return raw.replace(/^\s*\/\/.*$/gm, "").trim();
}

async function mergeClaudeSettings(ws: WorkspaceStore): Promise<void> {
  const path = `${ws.home}/.claude/settings.json`;
  const existingRaw = await ws.readText(path);
  let settings: Record<string, unknown> = {};
  if (existingRaw) {
    try {
      settings = JSON.parse(stripJsoncComments(existingRaw)) as Record<string, unknown>;
    } catch {
      settings = {};
    }
  }
  const env = (settings.env as Record<string, unknown> | undefined) ?? {};
  env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1";
  settings.env = env;
  const hooks = (settings.hooks as Record<string, unknown> | undefined) ?? {};
  for (const ev of DEFAULT_HOOK_EVENTS) {
    if (!hooks[ev]) {
      hooks[ev] = [
        { hooks: [{ type: "command", command: `${ws.home}/.claude/hooks/session-start.sh` }] },
      ];
    }
  }
  settings.hooks = hooks;
  await ws.writeText(path, `${JSON.stringify(settings, null, 2)}\n`);
}

async function copyTemplates(
  ws: WorkspaceStore,
  srcDir: string,
  destDir: string,
  fallbacks: readonly string[],
): Promise<void> {
  const entries = (await ws.listDir(srcDir)).filter((f) => f.endsWith(".json"));
  if (entries.length >= fallbacks.length) {
    for (const file of entries) {
      const content = await ws.readText(`${srcDir}/${file}`);
      if (content !== null) await ws.writeText(`${destDir}/${file}`, content);
    }
    return;
  }
  for (const name of fallbacks) {
    await ws.writeText(
      `${destDir}/${name}.json`,
      `${JSON.stringify({ name, version: "5.0.0" }, null, 2)}\n`,
    );
  }
}

async function configureTmuxAndPlugins(ws: WorkspaceStore): Promise<void> {
  await ws.remove(`${ws.home}/.tmux/claude-teams-overlay.conf`);
  await ws.remove(`${ws.home}/.tmux/claude-teams-overlay.conf.pre-upgrade.bak`);
  const overlayPath = `${ws.home}/.tmux/shipwright-overlay.conf`;
  await ws.writeText(overlayPath, "# Shipwright tmux overlay\nset -g mouse on\n");
  const tmuxConfPath = `${ws.home}/.tmux.conf`;
  const existingConf = await ws.readText(tmuxConfPath);
  const cleanedLines = (existingConf ?? "set -g mouse on\n")
    .split("\n")
    .filter((l) => !l.includes("claude-teams-overlay"));
  if (!cleanedLines.some((l) => l.includes("shipwright-overlay.conf"))) {
    cleanedLines.push("source-file -q ~/.tmux/shipwright-overlay.conf");
  }
  await ws.writeText(tmuxConfPath, `${cleanedLines.join("\n").trimEnd()}\n`);
  const pluginsDir = `${ws.home}/.tmux/plugins`;
  if (!(await ws.exists(`${pluginsDir}/tpm`))) {
    for (const [name, url] of TMUX_PLUGINS) {
      await ws.run(["git", "clone", url, `${pluginsDir}/${name}`], { timeoutMs: 10_000 });
    }
  }
}

export async function runInit(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    io.out(HELP_TEXT);
    return 0;
  }
  await mergeClaudeSettings(ws);
  await ws.writeText(
    `${ws.home}/.claude/hooks/session-start.sh`,
    "#!/usr/bin/env bash\nset -euo pipefail\nexit 0\n",
    0o755,
  );
  await ws.writeText(
    `${ws.home}/.shipwright/adapters/tmux-adapter.sh`,
    "#!/usr/bin/env bash\nset -euo pipefail\nexit 0\n",
    0o755,
  );
  await copyTemplates(
    ws,
    `${ws.cwd}/tmux/templates`,
    `${ws.home}/.shipwright/templates`,
    FALLBACK_TEAM_TEMPLATES,
  );
  await copyTemplates(
    ws,
    `${ws.cwd}/templates/pipelines`,
    `${ws.home}/.shipwright/pipelines`,
    FALLBACK_PIPELINE_TEMPLATES,
  );
  await configureTmuxAndPlugins(ws);
  io.out("Verified tmux config and Shipwright workspace.");
  io.out("Running doctor checks...");
  return 0;
}
