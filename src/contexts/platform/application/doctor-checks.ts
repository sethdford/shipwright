/** Core diagnostic sections for `shipwright doctor`. */
import type { DoctorIO, DoctorPort } from "../doctor-ports";
import {
  type CheckVerdict,
  type DoctorCounts,
  evaluateNodeVersion,
  evaluateTmuxVersion,
} from "../domain/doctor";

export class DoctorReporter {
  readonly counts: DoctorCounts = { pass: 0, warn: 0, fail: 0 };
  constructor(private readonly io: DoctorIO) {}

  section(title: string): void {
    this.io.out("");
    this.io.out(`  ${title}`);
    this.io.out("  ──────────────────────────────────────────");
  }
  pass(msg: string): void {
    this.counts.pass++;
    this.io.out(`✓ ${msg}`);
  }
  warn(msg: string): void {
    this.counts.warn++;
    this.io.out(`⚠ ${msg}`);
  }
  fail(msg: string): void {
    this.counts.fail++;
    this.io.err(`✗ ${msg}`);
  }
  info(msg: string): void {
    this.io.out(`▸ ${msg}`);
  }
  dim(msg: string): void {
    this.io.out(`    ${msg}`);
  }
  apply(v: CheckVerdict): void {
    if (v.status === "pass") this.pass(v.message);
    else if (v.status === "warn") this.warn(v.message);
    else if (v.status === "fail") this.fail(v.message);
    else this.info(v.message);
    for (const h of v.hints ?? []) this.dim(h);
  }
}

async function checkTmuxAndTools(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  if (port.commandExists("tmux")) {
    const res = await port.runCommand("tmux", ["-V"]);
    rep.apply(evaluateTmuxVersion(res.stdout));
  } else {
    rep.fail("tmux not installed");
    rep.dim("brew install tmux  (macOS)");
    rep.dim("sudo apt install tmux  (Ubuntu/Debian)");
  }
  if (port.dirExists(`${port.home()}/.tmux/plugins/tpm`)) rep.pass("TPM installed");
  else rep.warn("TPM not installed — run: shipwright tmux install");
  if (port.commandExists("jq")) {
    const res = await port.runCommand("jq", ["--version"]);
    rep.pass(`jq ${(res.stdout || res.stderr).trim().replace(/^jq-/, "")}`);
  } else {
    rep.fail("jq not installed — required for template parsing");
  }
  if (port.commandExists("claude")) rep.pass("Claude Code CLI found");
  else {
    rep.fail("Claude Code CLI not found");
    rep.dim("npm install -g @anthropic-ai/claude-code");
  }
}

async function checkRuntimeTools(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  if (port.platform() === "darwin") {
    if (port.commandExists("sandbox-exec")) rep.pass("Agent sandbox: ready (sandbox-exec)");
    else rep.fail("Agent sandbox: not ready — sandbox-exec not found");
  } else if (port.commandExists("bwrap") && port.commandExists("socat")) {
    rep.pass("Agent sandbox: ready (bubblewrap/socat or sandbox-exec)");
  } else {
    rep.warn("Agent sandbox: bubblewrap/socat not installed");
  }
  if (port.commandExists("node")) {
    const res = await port.runCommand("node", ["-v"]);
    rep.apply(evaluateNodeVersion(res.stdout));
  } else {
    rep.fail("Node.js not found");
  }
  if (port.commandExists("git")) {
    const res = await port.runCommand("git", ["--version"]);
    const ver = res.stdout.match(/([0-9]+\.[0-9]+\.[0-9]+)/)?.[1] ?? "installed";
    rep.pass(`git ${ver}`);
  } else {
    rep.fail("git not found");
  }
}

export async function checkPrerequisites(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  rep.section("PREREQUISITES");
  await checkTmuxAndTools(port, rep);
  await checkRuntimeTools(port, rep);
}

function checkHooksAndPerms(port: DoctorPort, rep: DoctorReporter): void {
  const home = port.home();
  const sensitive = [
    `${home}/.claude/settings.json`,
    `${home}/.shipwright/daemon-config.json`,
    `${port.cwd()}/.claude/daemon-config.json`,
  ];
  let permIssues = 0;
  for (const f of sensitive) {
    if (!port.fileExists(f)) continue;
    const mode = port.fileModeOctal(f);
    if (mode && mode !== "600") {
      rep.warn(`File ${f} is world-readable (perms: ${mode}, should be 600)`);
      permIssues++;
    }
  }
  if (permIssues === 0) {
    rep.pass("File permissions: all sensitive configs restricted to owner-only");
  }
  const hooksDir = `${home}/.claude/hooks`;
  if (!port.dirExists(hooksDir)) {
    rep.warn("No hooks directory at ~/.claude/hooks/");
    return;
  }
  const hooks = port.listDirFiles(hooksDir, ".sh");
  const nonExec = hooks.filter((h) => !port.isExecutable(`${hooksDir}/${h}`)).length;
  if (hooks.length > 0 && nonExec === 0) {
    rep.pass(`Hooks: ${hooks.length} scripts, all executable`);
  } else if (hooks.length > 0) {
    rep.warn(`Hooks: ${nonExec}/${hooks.length} scripts not executable`);
  } else {
    rep.warn("Hooks dir exists but no .sh scripts found");
  }
}

export function checkInstalledFiles(port: DoctorPort, rep: DoctorReporter): void {
  const home = port.home();
  rep.section("INSTALLED FILES");
  if (port.fileExists(`${home}/.tmux/shipwright-overlay.conf`)) {
    rep.pass("Overlay: ~/.tmux/shipwright-overlay.conf");
  } else {
    rep.fail("Overlay not found: ~/.tmux/shipwright-overlay.conf");
  }
  const tmuxConf = port.readTextFile(`${home}/.tmux.conf`);
  if (tmuxConf !== null) {
    if (tmuxConf.includes("shipwright-overlay")) rep.pass("Overlay sourced in ~/.tmux.conf");
    else rep.warn("Overlay not sourced in ~/.tmux.conf");
  } else {
    rep.warn("No ~/.tmux.conf found");
  }
  if (port.fileExists(`${home}/.claude/settings.json`)) {
    rep.pass("Settings: ~/.claude/settings.json");
  } else {
    rep.warn("No ~/.claude/settings.json");
  }
  checkHooksAndPerms(port, rep);
}

export async function checkAgentTeams(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  const home = port.home();
  rep.section("AGENT TEAMS");
  const settings = port.readTextFile(`${home}/.claude/settings.json`);
  if (settings === null) rep.fail("No ~/.claude/settings.json — agent teams not configured");
  else if (settings.includes("CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS")) {
    rep.pass("Agent teams enabled in settings.json");
  } else rep.fail("Agent teams NOT enabled in settings.json");

  const claudeMd = port.readTextFile(`${home}/.claude/CLAUDE.md`);
  if (claudeMd === null) rep.warn("No ~/.claude/CLAUDE.md — agents won't know Shipwright commands");
  else if (claudeMd.includes("Shipwright")) rep.pass("CLAUDE.md contains Shipwright instructions");
  else rep.warn("CLAUDE.md exists but missing Shipwright instructions");

  const tpls = port.listDirFiles(`${home}/.shipwright/templates`, ".json").length;
  if (tpls > 0) rep.pass(`Team templates: ${tpls} installed`);
  else rep.warn("No team templates at ~/.shipwright/templates/");

  const pips = port.listDirFiles(`${home}/.shipwright/pipelines`, ".json").length;
  if (pips > 0) rep.pass(`Pipeline templates: ${pips} installed`);
  else rep.warn("No pipeline templates at ~/.shipwright/pipelines/");

  if (port.commandExists("gh")) {
    const auth = await port.runCommand("gh", ["auth", "status"]);
    if (auth.ok) rep.pass("GitHub CLI: authenticated");
    else rep.warn("GitHub CLI installed but not authenticated");
  } else {
    rep.warn("GitHub CLI (gh) not installed — daemon/pipeline need it for PRs and issues");
  }
}

export function checkPathAndPane(port: DoctorPort, rep: DoctorReporter): void {
  const home = port.home();
  rep.section("PATH & CLI");
  const binDir = `${home}/.local/bin`;
  const pathParts = (port.env("PATH") ?? "").split(":");
  if (pathParts.includes(binDir)) rep.pass(`${binDir} is in PATH`);
  else rep.warn(`${binDir} is NOT in PATH`);

  const swPath = port.commandPath("sw");
  if (swPath) {
    const swDir = port.resolveRealDir(swPath) ?? binDir;
    rep.pass(`shipwright router found at ${swDir}/sw`);
  } else {
    rep.fail("shipwright command not found in PATH");
  }

  rep.section("PANE DISPLAY");
  const overlay = port.readTextFile(`${home}/.tmux/shipwright-overlay.conf`);
  if (overlay === null) rep.fail("Overlay not found — pane display features unavailable");
  else if (overlay.includes("after-split-window")) rep.pass("Overlay has color hooks (set-hook)");
  else rep.warn("Overlay missing color hooks — new panes may flash white");
  if (!port.env("TMUX")) rep.info("Not in tmux session — skipping runtime display checks");

  rep.section("ORPHAN CHECK");
  const teams = port.listSubdirs(`${home}/.claude/teams`);
  const orphans = teams.filter((t) => !port.fileExists(`${home}/.claude/teams/${t}/config.json`));
  if (orphans.length === 0) rep.pass("No orphaned team sessions");
  else for (const o of orphans) rep.warn(`Orphaned team dir: ${o} (no config.json)`);
}
