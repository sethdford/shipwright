/** Auto-fix routines for `shipwright doctor --fix` / `--fix-dry`. */
import type { DoctorIO, DoctorPort } from "../doctor-ports";
import { formatDoctorEventJsonl } from "../domain/doctor";
import {
  DEFAULT_BUDGET_JSON,
  DEFAULT_DAEMON_CONFIG_JSON,
  DEFAULT_SETTINGS_JSON,
} from "../domain/doctor-templates";

const emitFix = (port: DoctorPort, fields: Readonly<Record<string, string>>) =>
  port.emitEventLine(
    "doctor_fix",
    fields,
    formatDoctorEventJsonl(port.nowIso(), "doctor_fix", fields),
  );

async function fixMissingDirs(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  const home = port.home();
  const dirs = [
    `${home}/.shipwright`,
    `${home}/.shipwright/optimization`,
    `${home}/.shipwright/memory`,
    ".claude",
    ".claude/pipeline-artifacts",
    ".claude/agents",
    ".claude/hooks",
  ];
  let result: "fixed" | "skipped" = "fixed";
  for (const dir of dirs) {
    if (port.dirExists(dir)) continue;
    if (dryRun) {
      io.out(`▸   [DRY] Would create directory: ${dir}`);
    } else if (!port.mkdirp(dir)) {
      result = "skipped";
    } else {
      await emitFix(port, { type: "mkdir", path: dir });
    }
  }
  return result;
}

async function fixPermissions(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  const dir = port.scriptsDir();
  if (!dir || !port.dirExists(dir)) return "skipped";
  for (const file of port.listDirFiles(dir, ".sh")) {
    if (!file.startsWith("sw-")) continue;
    const full = `${dir}/${file}`;
    if (port.isExecutable(full)) continue;
    if (dryRun) {
      io.out(`▸   [DRY] Would chmod +x: ${full}`);
    } else {
      port.chmodExec(full);
      await emitFix(port, { type: "chmod", path: full });
    }
  }
  return "fixed";
}

async function fixMissingConfigs(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  if (!dryRun && !port.mkdirp(".claude")) return "skipped";
  const targets: readonly [string, string][] = [
    [".claude/daemon-config.json", DEFAULT_DAEMON_CONFIG_JSON],
    [".claude/settings.json", DEFAULT_SETTINGS_JSON],
    [`${port.home()}/.shipwright/budget.json`, DEFAULT_BUDGET_JSON],
  ];
  for (const [path, body] of targets) {
    if (port.fileExists(path)) continue;
    if (dryRun) {
      io.out(`▸   [DRY] Would create: ${path}`);
    } else {
      port.writeTextAtomic(path, body);
      await emitFix(port, { type: "create_config", path });
    }
  }
  return "fixed";
}

async function fixOverlay(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  const overlayDest = `${port.home()}/.tmux/shipwright-overlay.conf`;
  if (port.fileExists(overlayDest)) return "fixed";
  const repoRoot = port.repoRoot();
  const src = `${repoRoot}/tmux/shipwright-overlay.conf`;
  if (!repoRoot || !port.fileExists(src)) return "skipped";
  if (dryRun) io.out(`▸   [DRY] Would copy tmux overlay to: ${overlayDest}`);
  else {
    port.copyFile(src, overlayDest);
    await emitFix(port, { type: "copy_tmux", path: overlayDest });
  }
  return "fixed";
}

async function fixTmuxConfig(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  const result = await fixOverlay(port, io, dryRun);
  const tmuxConf = `${port.home()}/.tmux.conf`;
  const existing = port.readTextFile(tmuxConf);
  if (existing === null || existing.includes("shipwright-overlay")) return result;
  if (dryRun) io.out("▸   [DRY] Would update .tmux.conf to source overlay");
  else {
    port.copyFile(tmuxConf, `${tmuxConf}.bak`);
    port.appendText(tmuxConf, "source-file ~/.tmux/shipwright-overlay.conf\n");
    await emitFix(port, { type: "update_tmux", path: tmuxConf });
  }
  return result;
}

async function fixHooks(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<"fixed" | "skipped"> {
  const repoRoot = port.repoRoot();
  const repoHooks = repoRoot ? `${repoRoot}/templates/hooks` : null;
  if (!repoHooks || !port.dirExists(repoHooks)) return "skipped";
  if (!dryRun) port.mkdirp(".claude/hooks");
  for (const name of port.listDirFiles(repoHooks, ".sh")) {
    const dest = `.claude/hooks/${name}`;
    if (port.fileExists(dest)) continue;
    if (dryRun) io.out(`▸   [DRY] Would install hook: ${dest}`);
    else {
      port.copyFile(`${repoHooks}/${name}`, dest);
      port.chmodExec(dest);
      await emitFix(port, { type: "install_hook", hook: name });
    }
  }
  return "fixed";
}

type FixStep = readonly [string, string, string, () => Promise<"fixed" | "skipped">];

function buildFixSteps(port: DoctorPort, io: DoctorIO, dryRun: boolean): readonly FixStep[] {
  return [
    [
      "Creating missing directories...",
      "Directories created/verified",
      "Some directories could not be created",
      () => fixMissingDirs(port, io, dryRun),
    ],
    [
      "Fixing script permissions...",
      "Script permissions fixed",
      "Could not fix some permissions",
      () => fixPermissions(port, io, dryRun),
    ],
    [
      "Creating missing config files...",
      "Config files created",
      "Could not create some config files",
      () => fixMissingConfigs(port, io, dryRun),
    ],
    [
      "Configuring tmux...",
      "tmux configured",
      "tmux configuration skipped (overlay not found)",
      () => fixTmuxConfig(port, io, dryRun),
    ],
    [
      "Installing hooks...",
      "Hooks installed",
      "Hooks skipped (templates not found)",
      () => fixHooks(port, io, dryRun),
    ],
  ];
}

export async function runDoctorAutoFix(
  port: DoctorPort,
  io: DoctorIO,
  dryRun: boolean,
): Promise<void> {
  io.out("\n  AUTO-FIX SUMMARY\n  ──────────────────────────────────────────\n");
  let applied = 0;
  let skipped = 0;
  for (const [label, okMsg, skipMsg, fn] of buildFixSteps(port, io, dryRun)) {
    io.out(`▸ ${label}`);
    if ((await fn()) === "fixed") {
      io.out(`✓   ${okMsg}`);
      applied++;
    } else {
      io.out(`⚠   ${skipMsg}`);
      skipped++;
    }
  }
  io.out(`\n  ${applied} fixes applied  ${skipped} skipped\n`);
  io.out(
    dryRun
      ? "▸ Dry-run complete — no changes made"
      : "▸ Re-running doctor checks to verify fixes...\n",
  );
}
