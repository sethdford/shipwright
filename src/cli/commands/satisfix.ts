/** Thin CLI command for `shipwright satisfix` (v7.0 Pillar 2). */
import { runSatisfix } from "../../contexts/quality";
import type { Command } from "../command";

export const satisfixCommand: Command = {
  name: "satisfix",
  aliases: [],
  summary: "Verify 100% REQ-NNN requirement traceability and block satisficing shortcuts (v7.0)",
  usage:
    "shipwright satisfix verify --spec <spec.json> --evidence <ev.json> [--diff <patch>] [--json]",
  run(args, ctx) {
    return runSatisfix(args, ctx.workspace(), ctx.io);
  },
};
