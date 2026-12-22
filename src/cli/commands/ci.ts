import { runCi } from "../../contexts/integrations";
import type { Command } from "../command";

export const ciCommand: Command = {
  name: "ci",
  aliases: [],
  summary: "GitHub Actions CI/CD workflow generation, analysis, caching, secrets, and validation",
  usage:
    "shipwright ci <generate|analyze|matrix|cache|secrets|reusable|badges|runners|validate|help|version> [args]",
  moreFlags: ["--version"],
  async run(args, ctx) {
    const out = await runCi(args, ctx.ci(), ctx.version);
    for (const line of out.stdout) ctx.io.out(line);
    for (const line of out.stderr) ctx.io.err(line);
    return out.exitCode;
  },
};
