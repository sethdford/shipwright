import { runA2A } from "../../contexts/integrations";
import type { Command } from "../command";

export const a2aCommand: Command = {
  name: "a2a",
  aliases: [],
  summary: "Linux Foundation A2A v1.0 outbound client (discover, send, stream)",
  usage: "shipwright a2a <discover|send|stream> <origin> [options]",
  run(args, ctx) {
    return runA2A(args, ctx.a2a(), ctx.io);
  },
};
