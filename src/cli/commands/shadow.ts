/** Thin CLI command for `shipwright shadow` (v7.0 Pillar 4). */
import { FetchShadowHttpAdapter } from "../../adapters/delivery/fetch-shadow-http";
import { runShadow } from "../../contexts/delivery";
import type { Command } from "../command";

export const shadowCommand: Command = {
  name: "shadow",
  aliases: [],
  summary: "Differential production-traffic shadow replay and runtime invariant miner (v7.0)",
  usage: "shipwright shadow <mine|replay|compare> [options]",
  moreFlags: ["--max-latency-ratio <n>"],
  run(args, ctx) {
    return runShadow(args, ctx.workspace(), new FetchShadowHttpAdapter(), ctx.io);
  },
};
