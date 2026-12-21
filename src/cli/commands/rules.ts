/** Thin CLI command for `shipwright rules` (v10.0 Pillar 4: RuleEvolve Self-Evolving Coding Rules). */
import { runRulesCommand } from "../../contexts/learning";
import type { Command } from "../command";

export const rulesCommand: Command = {
  name: "rules",
  aliases: [],
  summary:
    "Eval-ratcheted self-evolving coding rules (add, compress, prune under token & safety budgets) (v10.0)",
  usage:
    "shipwright rules evolve (--demo | --pool <pool.json>) [--signals <signals.json>] [--ratchet-accept] [--json]",
  run(args, ctx) {
    return runRulesCommand(args, ctx.workspace(), ctx.io);
  },
};
