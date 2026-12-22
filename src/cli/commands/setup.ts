import { runSetup } from "../../contexts/platform";
import type { Command } from "../command";

export const setupCommand: Command = {
  name: "setup",
  aliases: [],
  summary: "Interactive 4-phase Shipwright onboarding wizard",
  usage: "shipwright setup [--skip-daemon-prompt]",
  subcommands: ["help"],
  run(args, ctx) {
    return runSetup(args, ctx.workspace(), ctx.io);
  },
};
