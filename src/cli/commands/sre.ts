import { runCausalCli } from "../../contexts/observability";
import { runSre } from "../../contexts/orchestration";
import type { Command } from "../command";

export const sreCommand: Command = {
  name: "sre",
  aliases: [],
  summary:
    "Autonomous SRE, Causely OTLP<->AST causal root-cause engine & universal event triggers (v12.0)",
  usage:
    "shipwright sre <triage|mitigate|heal|status|causal> [--input PATH] [--service NAME] [--demo] [--json]",
  subcommands: ["triage", "mitigate", "heal", "status", "causal", "help"],
  needs: {
    triage: ["--input|--title|--error-pct"],
    mitigate: ["--input|--title|--error-pct"],
    heal: ["--input|--title|--error-pct"],
    causal: ["--demo"],
  },
  run(args, ctx) {
    if (args[0] === "causal") return Promise.resolve(runCausalCli(args.slice(1), ctx.io));
    return runSre(args, ctx.workspace(), ctx.io, new Date().toISOString());
  },
};
