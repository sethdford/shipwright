/** Help text rendering for `shipwright connect`. */

export function renderConnectHelp(version: string): string {
  return [
    "",
    `  Shipwright Connect  v${version}`,
    "  ══════════════════════════════════════════",
    "",
    "  USAGE",
    "    shipwright connect <command> [options]",
    "",
    "  COMMANDS",
    "    start [--url <url>]    Start syncing local state to dashboard",
    "    stop                   Stop the connect process",
    "    status                 Show connection status",
    "    join [--url <url>] [--token-file <path>]  Join a team (token is prompted)",
    "",
    "  START OPTIONS",
    "    --url <url>          Dashboard URL (default: from team-config or localhost:8767)",
    "",
    "  IDENTITY  (auto-detected, override with env vars)",
    "    DEVELOPER_ID         Developer name (default: git user.name or $USER)",
    "    MACHINE_NAME         Machine name (default: hostname -s)",
    "    DASHBOARD_URL        Dashboard URL (default: http://localhost:8767)",
    "",
    "  EXAMPLES",
    "    shipwright connect start",
    "    shipwright connect start --url http://team-server:8767",
    "    shipwright connect join --url http://team-server:8767",
    "    shipwright connect status",
    "    shipwright connect stop",
    "",
  ].join("\n");
}
