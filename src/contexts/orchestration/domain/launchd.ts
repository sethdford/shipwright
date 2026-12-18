/** Pure domain logic for `shipwright launchd` (macOS launchd & Linux systemd supervision). */

export type SupervisorOs = "macos" | "linux" | "unknown";

export type LaunchdCommand =
  | { readonly kind: "install" }
  | { readonly kind: "uninstall" }
  | { readonly kind: "status" }
  | { readonly kind: "logs"; readonly service: string }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly raw: string };

export interface PlistSpec {
  readonly label: string;
  readonly programArguments: readonly string[];
  readonly workingDirectory: string;
  readonly stdoutPath: string;
  readonly stderrPath: string;
}

export interface SystemdUnitSpec {
  readonly unitName: string;
  readonly description: string;
  readonly execStart: string;
}

export interface SupervisorServicePaths {
  readonly home: string;
  readonly repoDir: string;
  readonly plistDir: string;
  readonly systemdUserDir: string;
  readonly logDir: string;
  readonly teamConfigPath: string;
}

export const MACOS_SERVICES = [
  { key: "daemon", title: "Daemon", label: "com.shipwright.daemon" },
  { key: "dashboard", title: "Dashboard", label: "com.shipwright.dashboard" },
  { key: "connect", title: "Connect", label: "com.shipwright.connect" },
] as const;

export const LINUX_SERVICES = [
  { key: "daemon", title: "Daemon", unit: "shipwright-daemon.service" },
  { key: "dashboard", title: "Dashboard", unit: "shipwright-dashboard.service" },
  { key: "connect", title: "Connect", unit: "shipwright-connect.service" },
] as const;

export function detectSupervisorOs(ostype: string | undefined, platform: string): SupervisorOs {
  const raw = ostype?.trim();
  if (raw) {
    if (raw.startsWith("darwin")) return "macos";
    if (raw.startsWith("linux")) return "linux";
    return "unknown";
  }
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return "unknown";
}

export function parseLaunchdArgs(args: readonly string[]): LaunchdCommand {
  const sub = args[0] ?? "help";
  switch (sub) {
    case "install":
      return { kind: "install" };
    case "uninstall":
      return { kind: "uninstall" };
    case "status":
      return { kind: "status" };
    case "logs":
      return { kind: "logs", service: args[1] || "shipwright-daemon.service" };
    case "help":
    case "--help":
    case "-h":
      return { kind: "help" };
    default:
      return { kind: "unknown", raw: sub };
  }
}

export function renderPlist(spec: PlistSpec): string {
  const progArgs = spec.programArguments.map((a) => `        <string>${a}</string>`).join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `    <key>Label</key>`,
    `    <string>${spec.label}</string>`,
    `    <key>ProgramArguments</key>`,
    `    <array>`,
    progArgs,
    `    </array>`,
    `    <key>WorkingDirectory</key>`,
    `    <string>${spec.workingDirectory}</string>`,
    `    <key>KeepAlive</key>`,
    `    <true/>`,
    `    <key>RunAtLoad</key>`,
    `    <true/>`,
    `    <key>StandardOutPath</key>`,
    `    <string>${spec.stdoutPath}</string>`,
    `    <key>StandardErrorPath</key>`,
    `    <string>${spec.stderrPath}</string>`,
    `    <key>EnvironmentVariables</key>`,
    `    <dict>`,
    `        <key>PATH</key>`,
    `        <string>/opt/homebrew/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>`,
    `        <key>HOME</key>`,
    `        <string>$HOME</string>`,
    `        <key>LANG</key>`,
    `        <string>en_US.UTF-8</string>`,
    `    </dict>`,
    `</dict>`,
    `</plist>`,
    "",
  ].join("\n");
}

export function renderSystemdUnit(spec: SystemdUnitSpec): string {
  return [
    "[Unit]",
    `Description=${spec.description}`,
    "After=network.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${spec.execStart}`,
    "Restart=on-failure",
    "RestartSec=10",
    "StandardOutput=journal",
    "StandardError=journal",
    `SyslogIdentifier=${spec.unitName}`,
    'Environment="PATH=/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:$HOME/.local/bin"',
    'Environment="HOME=$HOME"',
    'Environment="LANG=C.UTF-8"',
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function renderLaunchdHelp(version: string, os: SupervisorOs): string {
  return [
    "",
    `  Shipwright Supervisor  v${version}`,
    "  ════════════════════════════════════════════",
    "",
    "  USAGE",
    "    shipwright launchd <command>",
    "",
    `  PLATFORM: ${os}`,
    "",
    "  COMMANDS",
    "    install      Install services for daemon and dashboard (auto-start on boot)",
    "    uninstall    Remove services and stop running daemons",
    "    status       Check status of services",
    "    logs         Tail service logs (systemd only)",
    "    help         Show this help message",
    "",
    "  EXAMPLES",
    "    shipwright launchd install   # Set up auto-start on boot",
    "    shipwright launchd status    # Check if services are running",
    "    shipwright launchd logs      # View service logs",
    "    shipwright launchd uninstall # Remove auto-start",
    "",
  ].join("\n");
}
