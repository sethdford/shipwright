import { runRecruit } from "../../contexts/teams";
import type { Command } from "../command";

export const recruitCommand: Command = {
  name: "recruit",
  aliases: [],
  summary: "Agent role catalog, matching, team composition, and performance profiles",
  usage: "shipwright recruit <roles|match|team|profiles|stats|evaluate|promote|onboard|help>",
  run(args, ctx) {
    return runRecruit(args, ctx.workspace(), ctx.io);
  },
};
