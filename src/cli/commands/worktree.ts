import { parseWorktreeArgs, runWorktreeAction } from "../../contexts/delivery";
import type { Command } from "../command";

const usage = `USAGE
  shipwright worktree <command> [options]

COMMANDS
  create <name> [--branch <branch>]   Create a worktree for an agent
  list                                List active agent worktrees
  sync <name>                         Pull latest main into a worktree
  sync-all                            Sync all worktrees with main
  merge <name>                        Merge worktree branch back to main
  merge-all                           Merge all worktree branches sequentially
  remove <name>                       Remove a single worktree
  cleanup                             Remove ALL worktrees and branches
  status                              Show status of all worktrees
  help                                Show this help

EXAMPLES
  shipwright worktree create agent-1                  Create worktree on branch loop/agent-1
  shipwright worktree create agent-1 --branch feat    Custom branch name
  shipwright worktree merge-all                       Merge all agent work back to main
  shipwright worktree cleanup                         Remove all worktrees when done`;

export const worktreeCommand: Command = {
  name: "worktree",
  aliases: [],
  summary: "Git worktree management for multi-agent isolation",
  usage,
  async run(args, ctx) {
    const parsed = parseWorktreeArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      if (parsed.hint) ctx.io.out(parsed.hint);
      return 1;
    }
    if (parsed.action.kind === "help") {
      ctx.io.out(usage);
      return 0;
    }
    const res = await runWorktreeAction(ctx.worktree(), parsed.action);
    for (const line of res.stdout) ctx.io.out(line);
    for (const line of res.stderr) ctx.io.err(line);
    return res.exitCode;
  },
};
