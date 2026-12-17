import { parseActivityArgs, runActivity } from "../../contexts/observability";
import type { Command } from "../command";

const usage = `shipwright activity — Live agent activity stream

USAGE
  shipwright activity [subcommand] [options]

SUBCOMMANDS
  watch                      Live stream of agent activity (default)
  snapshot                   Current state of all active agents
  history [range]            Replay past activity (e.g., '1h', '10m', 'all')
  stats                      Running counters (events, commits, tests, agents)
  agents                     List known agents and last activity
  help                       Show this help message

OPTIONS
  --type <type>              Filter events by type (e.g., 'stage.completed')
  --agent <name>             Filter by agent name
  --team <name>              Filter by team
  --stage <name>             Filter by pipeline stage (e.g., 'build')

EXAMPLES
  shipwright activity                    # Live stream
  shipwright activity watch --type stage.*  # Only stage events
  shipwright activity history 1h           # Last hour
  shipwright activity snapshot             # Current state
  shipwright activity stats                # Counters`;

export const activityCommand: Command = {
  name: "activity",
  aliases: [],
  summary: "Live agent activity stream, snapshot, history, statistics, and known agents",
  usage,
  async run(args, ctx) {
    const parsed = parseActivityArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      ctx.io.out(usage);
      return 1;
    }
    if (parsed.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const res = await runActivity(ctx.observability().activity, parsed.request, (line) =>
      ctx.io.out(line),
    );
    if (!res.ok) {
      ctx.io.err(`✗ ${res.error}`);
      return 1;
    }
    if (res.output !== undefined) ctx.io.out(res.output);
    return 0;
  },
};
