/** Thin CLI command for `shipwright github-app`. */
import { runGithubApp } from "../../contexts/integrations";
import type { Command } from "../command";

export const githubAppCommand: Command = {
  name: "github-app",
  aliases: [],
  summary: "Configure GitHub App manifests, webhooks, and installation tokens",
  usage: "shipwright github-app <status|manifest|events|token|verify|help> [args]",
  run(args, ctx) {
    return runGithubApp(args, ctx.workspace(), ctx.githubApp(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
