import { runSre } from "../../contexts/orchestration";
import type { Command } from "../command";

export const sreCommand: Command = {
  name: "sre",
  aliases: [],
  summary:
    "Autonomous SRE & universal event triggers (OTLP SLO, PagerDuty, CI, CVE) — triage, mitigate, heal",
  usage:
    "shipwright sre <triage|mitigate|heal|status> [--input PATH] [--service NAME] [--error-pct N] [--json]",
  run(args, ctx) {
    return runSre(args, ctx.workspace(), ctx.io, new Date().toISOString());
  },
};
