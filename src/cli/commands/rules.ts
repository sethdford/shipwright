/** Thin CLI command for `shipwright rules` (v10.0 RuleEvolve + v11.0 Repo2Skill-Evo skill-rot auditor). */
import { runRulesCommand, runSkillRotAuditCommand } from "../../contexts/learning";
import type { Command } from "../command";

export const rulesCommand: Command = {
  name: "rules",
  aliases: [],
  summary:
    "Eval-ratcheted self-evolving coding rules (RuleEvolve) & silent skill-rot auditor (Repo2Skill-Evo)",
  usage:
    "shipwright rules <evolve|audit-skills> [--demo | --pool FILE | --dir .claude/skills] [--ratchet-accept] [--json]",
  run(args, ctx) {
    if (args[0] === "audit-skills") {
      return runSkillRotAuditCommand(args.slice(1), ctx.workspace(), ctx.io);
    }
    return runRulesCommand(args, ctx.workspace(), ctx.io);
  },
};
