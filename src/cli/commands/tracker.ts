import { runTracker } from "../../contexts/integrations";
import type { Command } from "../command";

export const trackerCommand: Command = {
  name: "tracker",
  aliases: [],
  summary: "External issue tracker router (Linear, Jira, GitHub)",
  usage: "shipwright tracker <available|status|notify|describe|init|help>",
  needs: {
    notify: ["<event>", "<issue>"],
    describe: ["<stage>"],
    init: ["<provider>"],
  },
  run(args, ctx) {
    return runTracker(args, ctx.workspace(), ctx.io);
  },
};
