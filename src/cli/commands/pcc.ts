/** Thin CLI command for `shipwright pcc` (v7.0 Pillar 5). */
import { runPcc } from "../../contexts/quality";
import type { Command } from "../command";

export const pccCommand: Command = {
  name: "pcc",
  aliases: [],
  summary: "Verify an 8-gate Proof-Carrying Change bundle via the <250-LOC TCB kernel (v7.0)",
  usage: "shipwright pcc <verify|init> [--bundle <file.json>] [--demo] [--json]",
  needs: {
    verify: ["--bundle"],
  },
  run(args, ctx) {
    return runPcc(args, ctx.workspace(), ctx.io);
  },
};
