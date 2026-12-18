import { runRedteam } from "../../contexts/quality";
import type { Command } from "../command";

export const redteamCommand: Command = {
  name: "redteam",
  aliases: [],
  summary: "Exploit-gated adversarial security verification and MCP/skill supply-chain pinning",
  usage: "shipwright redteam <scan|verify-patch|pin|verify-pins> [options]",
  run(args, ctx) {
    return runRedteam(args, ctx.redteam(), ctx.io);
  },
};
