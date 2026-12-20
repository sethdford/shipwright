/** Thin CLI command for `shipwright campaign` (v8.0 Pillar 5: SWE-EVO). */
import { runCampaignCommand } from "../../contexts/delivery";
import type { Command } from "../command";

export const campaignCommand: Command = {
  name: "campaign",
  aliases: [],
  summary:
    "Plan, contract-verify, and rollback interdependent multi-PR release evolution campaigns (v8.0)",
  usage:
    "shipwright campaign <plan|verify|rollback> --file <campaign.json> [--failed <pr-id>] [--json]",
  run(args, ctx) {
    return runCampaignCommand(args, ctx.workspace(), ctx.io);
  },
};
