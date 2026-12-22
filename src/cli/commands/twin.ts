import { runTwin } from "../../contexts/delivery";
import type { Command } from "../command";

export const twinCommand: Command = {
  name: "twin",
  aliases: [],
  summary: "Ephemeral production-twin sandbox, traffic replay, and chaos fault verification",
  usage: "shipwright twin <plan|verify|chaos|help> [--manifest PATH] [--chaos-rate 0..1] [--json]",
  subcommands: ["plan", "verify", "chaos", "help"],
  run(args, ctx) {
    return runTwin(args, ctx.twin(), ctx.files(), ctx.io);
  },
};
