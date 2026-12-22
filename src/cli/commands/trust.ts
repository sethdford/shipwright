import { runTrust } from "../../contexts/delivery";
import type { Command } from "../command";

export const trustCommand: Command = {
  name: "trust",
  aliases: [],
  summary: "Cryptographic ProofReceipt attestations and 3-tier auto-merge trust policy",
  usage: "shipwright trust <evaluate|gate|sign|verify> [options]",
  run(args, ctx) {
    return runTrust(args, ctx.trust(), ctx.io);
  },
};
