/** Thin CLI command for `shipwright public-dashboard`. */
import { runPublicDashboard } from "../../contexts/observability";
import type { Command } from "../command";

export const publicDashboardCommand: Command = {
  name: "public-dashboard",
  aliases: ["share"],
  summary: "Export shareable static status dashboards, embeds, and revocable share links",
  usage: "shipwright public-dashboard <export|share|embed|list|revoke|cleanup|config|help> [args]",
  run(args, ctx) {
    return runPublicDashboard(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
