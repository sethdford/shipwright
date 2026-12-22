/** Extended diagnostic sections for `shipwright doctor`. */
import type { DoctorPort } from "../doctor-ports";
import {
  evaluateDiskSpaceGb,
  evaluateTerm,
  evaluateTerminalProgram,
  isValidJson,
  parseAdaptiveSamples,
  parseDaemonIntelligence,
  parseHeartbeatCounts,
  parseTrackerConfig,
} from "../domain/doctor";
import type { DoctorReporter } from "./doctor-checks";

export async function checkEnvAndTerminal(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  const home = port.home();
  rep.section("ENVIRONMENT");
  for (const dir of [`${home}/.claude`, `${home}/.claude/hooks`, `${home}/.shipwright`]) {
    const label = dir.replace(home, "~");
    if (port.dirExists(dir)) rep.pass(`Directory: ${label}`);
    else rep.warn(`Missing directory: ${label}`);
  }
  rep.apply(evaluateTerm(port.env("TERM") ?? ""));
  const dfArgs = port.platform() === "darwin" ? ["-g", home] : ["-BG", home];
  const df = await port.runCommand("df", dfArgs);
  const line = df.stdout.split("\n")[1] ?? "";
  const avail = Number.parseInt((line.trim().split(/\s+/)[3] ?? "").replace(/G$/i, ""), 10);
  if (!Number.isNaN(avail)) rep.apply(evaluateDiskSpaceGb(avail));

  rep.section("TERMINAL");
  rep.apply(
    evaluateTerminalProgram(port.env("TERM_PROGRAM") ?? "unknown", port.env("LC_TERMINAL")),
  );
}

export function checkTrackerAndHeartbeats(port: DoctorPort, rep: DoctorReporter): void {
  const home = port.home();
  rep.section("ISSUE TRACKER");
  const raw = port.readTextFile(`${home}/.shipwright/tracker-config.json`);
  const tracker = raw ? parseTrackerConfig(raw) : null;
  if (tracker && tracker.provider !== "none" && tracker.provider !== "") {
    rep.pass(`Tracker provider: ${tracker.provider}`);
  } else {
    rep.info("  No tracker configured (optional — run shipwright tracker init)");
  }

  rep.section("HEARTBEATS & CHECKPOINTS");
  const hbDir = `${home}/.shipwright/heartbeats`;
  if (port.dirExists(hbDir)) {
    rep.pass("Heartbeat directory: ~/.shipwright/heartbeats");
    const files = port
      .listDirFiles(hbDir, ".json")
      .map((f) => port.readTextFile(`${hbDir}/${f}`) ?? "");
    const { active, stale } = parseHeartbeatCounts(files, port.nowEpoch());
    if (active > 0) rep.pass(`Active heartbeats: ${active}`);
    if (stale > 0) rep.warn(`Stale heartbeats: ${stale} (>120s old)`);
  } else {
    rep.info("  No heartbeat directory (created automatically when agents run)");
  }
  const cpDir = ".claude/pipeline-artifacts/checkpoints";
  if (port.dirExists(cpDir)) {
    const count = port.listDirFiles(cpDir, "-checkpoint.json").length;
    rep.pass(
      count > 0
        ? `Checkpoints: ${count} saved`
        : "Checkpoint directory exists (no checkpoints saved)",
    );
  } else {
    rep.info("  No checkpoint directory (created on first checkpoint save)");
  }
}

function checkMachines(raw: string | null, rep: DoctorReporter): void {
  rep.section("REMOTE MACHINES");
  if (!raw || !isValidJson(raw)) {
    rep.info("  No remote machines (optional — run shipwright remote add)");
    return;
  }
  const parsed = JSON.parse(raw) as { machines?: unknown[] };
  const count = Array.isArray(parsed.machines) ? parsed.machines.length : 0;
  if (count > 0) rep.pass(`Registered machines: ${count}`);
  else rep.info("  No machines registered (add with: shipwright remote add)");
}

function checkConnect(pidRaw: string | null, port: DoctorPort, rep: DoctorReporter): void {
  if (!pidRaw) {
    rep.info("  Team connect not configured (optional)");
    return;
  }
  const pid = Number.parseInt(pidRaw.trim(), 10);
  if (!Number.isNaN(pid) && port.pidAlive(pid)) {
    rep.pass(`Connect process: running (PID ${pid})`);
  } else rep.warn("Connect process: PID file exists but process not running");
}

export function checkRemoteAndTeam(port: DoctorPort, rep: DoctorReporter): void {
  const state = (name: string) => port.readTextFile(`${port.home()}/.shipwright/${name}`);
  checkMachines(state("machines.json"), rep);
  rep.section("TEAM CONNECTIVITY");
  checkConnect(state("connect.pid"), port, rep);
  const teamRaw = state("team-config.json");
  if (teamRaw === null) rep.info("  Team config not found (optional — run shipwright init)");
  else if (isValidJson(teamRaw)) rep.pass("Team config: valid JSON");
  else rep.fail("Team config: invalid JSON");
}

function dashPathFor(repoRoot: string | null, port: DoctorPort) {
  if (repoRoot && port.fileExists(`${repoRoot}/dashboard/server.ts`))
    return `${repoRoot}/dashboard`;
  if (port.fileExists(`${port.home()}/.local/share/shipwright/dashboard/server.ts`))
    return `${port.home()}/.local/share/shipwright/dashboard`;
  return null;
}

export async function checkGithubAndDashboard(
  port: DoctorPort,
  rep: DoctorReporter,
): Promise<void> {
  rep.section("GITHUB INTEGRATION");
  if (port.commandExists("gh")) {
    const auth = await port.runCommand("gh", ["auth", "status"]);
    if (auth.ok) rep.pass("gh CLI authenticated");
    else rep.warn("gh CLI not authenticated — run: gh auth login");
  } else {
    rep.warn("gh CLI not installed — GitHub integration disabled");
  }

  rep.section("DASHBOARD & DEPENDENCIES");
  if (port.commandExists("bun")) {
    const ver = await port.runCommand("bun", ["--version"]);
    rep.pass(`bun ${ver.stdout.trim() || "installed"}`);
  } else {
    rep.warn("bun not found — required for shipwright dashboard");
  }
  const repoRoot = port.repoRoot();
  const dashPath = dashPathFor(repoRoot, port);
  if (dashPath) {
    rep.pass(`Dashboard server found: ${dashPath}/server.ts`);
  } else {
    rep.warn("Dashboard files not found");
  }
}

export async function checkDatabase(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  rep.section("DATABASE HEALTH");
  if (!port.commandExists("sqlite3")) {
    rep.warn("sqlite3 not installed — DB features disabled");
    return;
  }
  const ver = await port.runCommand("sqlite3", ["--version"]);
  rep.pass(`sqlite3 ${(ver.stdout.trim().split(" ")[0] ?? "unknown").trim()}`);
  const dbPath = `${port.home()}/.shipwright/shipwright.db`;
  if (!port.fileExists(dbPath)) {
    rep.warn("Database not initialized — run: shipwright db init");
    return;
  }
  rep.pass(`Database exists: ${dbPath}`);
  const bytes = port.fileSizeBytes(dbPath) ?? 0;
  rep.pass(`Database size: ${(bytes / 1048576).toFixed(1)} MB`);
}

async function checkClaudeCli(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  if (!port.commandExists("claude")) {
    rep.fail("Claude CLI: not found");
    return;
  }
  const res = await port.runCommand("claude", ["--version"]);
  if (res.ok) rep.pass("Claude CLI: installed (sign-in is not checked here)");
  else rep.warn("Claude CLI: installed but does not start");
}

function checkDaemonIntelligence(port: DoctorPort, rep: DoctorReporter): void {
  const repoRoot = port.repoRoot();
  const folders = [port.cwd(), ...(repoRoot ? [repoRoot] : []), port.home()];
  const cfgPath = folders
    .map((folder) => `${folder}/.claude/daemon-config.json`)
    .find((path) => port.fileExists(path));
  if (!cfgPath) {
    rep.warn("daemon-config.json not found — intelligence defaults to auto");
    return;
  }
  const { intel, composer } = parseDaemonIntelligence(port.readTextFile(cfgPath) ?? "");
  const usable = port.commandExists("claude") ? ["true", "auto"] : ["true"];
  const tell = (name: string, value: string) => {
    if (usable.includes(value)) rep.pass(`${name}: ${value}`);
    else rep.warn(`${name}: ${value}`);
  };
  tell("intelligence.enabled", intel);
  tell("composer", composer);
}

export async function checkIntelligence(port: DoctorPort, rep: DoctorReporter): Promise<void> {
  rep.section("INTELLIGENCE FEATURES");
  await checkClaudeCli(port, rep);
  checkDaemonIntelligence(port, rep);
  const modelRaw = port.readTextFile(`${port.home()}/.shipwright/adaptive-models.json`);
  if (modelRaw === null) {
    rep.warn("Adaptive model: not found");
    return;
  }
  const samples = parseAdaptiveSamples(modelRaw);
  if (samples > 0) rep.pass(`Adaptive model: trained (${samples} samples)`);
  else rep.warn("Adaptive model: exists but no training data");
}

export function checkPlatformHealth(
  port: DoctorPort,
  rep: DoctorReporter,
  skipScan: boolean,
): void {
  rep.section("PLATFORM HEALTH");
  const repoRoot = port.repoRoot();
  const phRaw = repoRoot ? port.readTextFile(`${repoRoot}/.claude/platform-hygiene.json`) : null;
  if (phRaw && isValidJson(phRaw)) {
    const obj = JSON.parse(phRaw) as { counts?: Record<string, number> };
    const c = obj.counts ?? {};
    rep.pass(
      `Platform hygiene: hardcoded=${c.hardcoded ?? 0} fallback=${c.fallback ?? 0} TODO=${c.todo ?? 0} FIXME=${c.fixme ?? 0} HACK=${c.hack ?? 0}`,
    );
  } else if (skipScan) {
    rep.info("  Platform hygiene skipped (--skip-platform-scan)");
  } else {
    rep.warn("Platform hygiene not run — run: shipwright hygiene platform-refactor");
  }
}
