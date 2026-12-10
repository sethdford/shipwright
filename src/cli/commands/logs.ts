import { parseLogsArgs, runLogs } from "../../contexts/observability";
import type { Command } from "../command";

const usage = `USAGE
  shipwright logs                              List available log directories
  shipwright logs <team>                       Show logs for a team (captures live)
  shipwright logs <team> --pane <agent>        Show specific agent's log
  shipwright logs <team> --follow              Tail logs in real-time
  shipwright logs <team> --grep <pattern>      Search logs for a pattern
  shipwright logs --capture                    Capture all team pane scrollback now

OPTIONS
  --pane <name>     Filter to a specific agent pane by title
  --follow, -f      Tail the most recent log file
  --grep <pat>      Search across log files with a pattern
  --capture         Capture current scrollback from all team panes
  --help, -h        Show this help`;

export const logsCommand: Command = {
  name: "logs",
  aliases: [],
  summary: "View and search agent pane logs",
  usage,
  async run(args, ctx) {
    const parsed = parseLogsArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      if (parsed.showUsage) ctx.io.out(usage);
      return 1;
    }
    if (parsed.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const result = await runLogs(ctx.observability().logs, parsed.request);
    for (const line of result.stdout) ctx.io.out(line);
    for (const line of result.stderr) ctx.io.err(line);
    return result.exitCode;
  },
};
