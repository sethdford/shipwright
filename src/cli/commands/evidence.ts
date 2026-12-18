/** Thin CLI command for `shipwright evidence` (machine-verifiable proof). */
import { parseEvidenceArgs, runEvidence } from "../../contexts/quality";
import type { Command } from "../command";

export const evidenceCommand: Command = {
  name: "evidence",
  aliases: ["ev"],
  summary: "Machine-verifiable proof collectors, manifest verification, and quality scoring",
  usage:
    "shipwright evidence <capture|verify|pre-pr|status|types|quality-score|artifact|help> [args]",
  async run(args, ctx) {
    return runEvidence(parseEvidenceArgs(args), ctx.evidence(), ctx.io);
  },
};
