import { runGithubQuery } from "../../contexts/integrations";
import type { Command } from "../command";

export const githubCommand: Command = {
  name: "github",
  aliases: ["gh-context"],
  summary: "Read-only GitHub repository context, CODEOWNERS and TTL cache",
  usage:
    "shipwright github <detect-repo|context|contributors|codeowners|protection|security|dependabot|history|blame|actions|frequency|similar|cache|help> [<owner> <repo>] [<argument>]",
  run(args, ctx) {
    return runGithubQuery(args, ctx.workspace(), ctx.io);
  },
};
