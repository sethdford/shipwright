import { runPm } from "../../contexts/planning";
import type { Command } from "../command";

export const pmCommand: Command = {
  name: "pm",
  aliases: [],
  summary: "Autonomous Product Manager: issue analysis, team and stage planning",
  usage: "shipwright pm <analyze|team|orchestrate|recommend|history|learn|help>",
  needs: {
    analyze: ["<issue>"],
    team: ["<issue>"],
    orchestrate: ["<issue>"],
    recommend: ["<issue>"],
  },
  run(args, ctx) {
    return runPm(args, ctx.workspace(), ctx.io);
  },
};
