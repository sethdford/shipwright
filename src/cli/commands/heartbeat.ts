import { runHeartbeat } from "../../contexts/observability";
import type { Command } from "../command";

export const heartbeatCommand: Command = {
  name: "heartbeat",
  aliases: [],
  summary: "File-based agent heartbeat protocol — write, check, list, clear",
  usage: "shipwright heartbeat <write|check|list|clear> [job-id] [options]",
  run(args, ctx) {
    return runHeartbeat(args, ctx.workspace(), ctx.io);
  },
};
