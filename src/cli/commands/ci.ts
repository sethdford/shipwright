import { runCiCommand } from "../../contexts/integrations";
import type { Command } from "../command";

export const ciCommand: Command = {
  name: "ci",
  aliases: [],
  summary: "GitHub Actions CI/CD workflow generation, validation, caching, and analysis",
  usage:
    "shipwright ci <generate|analyze|matrix|cache|secrets|reusable|badges|runners|validate|help|version>",
  async run(args, ctx) {
    return runCiCommand(args, ctx.ci(), ctx.io);
  },
};
