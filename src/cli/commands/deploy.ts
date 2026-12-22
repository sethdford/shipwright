import { runDeploy } from "../../contexts/integrations";
import type { Command } from "../command";

export const deployCommand: Command = {
  name: "deploy",
  aliases: ["deploys", "deployments"],
  summary: "GitHub Deployments inspection, rollback planning and ledger",
  usage: "shipwright deploy <list|latest|status|plan-rollback|record|help>",
  moreFlags: ["--table"],
  needs: {
    record: ["<deploy-id>", "<environment>", "<ref>", "<state>"],
  },
  run(args, ctx) {
    return runDeploy(args, ctx.workspace(), ctx.io);
  },
};
