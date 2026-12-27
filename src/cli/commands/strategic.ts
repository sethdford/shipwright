import { checkIntake } from "../../contexts/orchestration";
import {
  MAX_OPEN_STRATEGIC,
  runStrategic,
  STRATEGIC_LABEL,
  type StrategicPorts,
} from "../../contexts/planning";
import { ok } from "../../shared/kernel/result";
import type { Command, CommandContext } from "../command";

const MAX_TITLES = 200;

/** Wires `strategic run` to Claude, the intake gate and the fenced GitHub writer. */
function strategicPorts(ctx: CommandContext): StrategicPorts {
  const backlog = ctx.backlog();
  return {
    agent: backlog.agent,
    filed: () => ctx.split().labelled(STRATEGIC_LABEL),
    openTitles: async () => {
      const open = await backlog.listOpenIssues(MAX_TITLES);
      return open.ok ? ok(open.value.map((issue) => issue.title)) : open;
    },
    refusedByIntake: async (title) => {
      const { safety } = ctx.daemon();
      const gate = await checkIntake(safety, title, STRATEGIC_LABEL, MAX_OPEN_STRATEGIC);
      if (!gate.ok) return gate;
      const { allowed, duplicateOf, openAuto } = gate.value;
      if (duplicateOf !== null) return ok(`#${duplicateOf} is already open for it`);
      return ok(allowed ? null : `${openAuto} strategic issues are open already`);
    },
    createIssue: (title, body) => ctx.split().createIssue(title, body, [STRATEGIC_LABEL]),
    record: (type, data) => backlog.recordEvent(type, data),
  };
}

export const strategicCommand: Command = {
  name: "strategic",
  aliases: ["strategy"],
  summary: "Proposes the next issues from STRATEGY.md, and tells what became of them",
  usage: "shipwright strategic <run [--file]|status|outcomes|context|prompt|cooldown|parse|help>",
  needs: {
    parse: ["<text>"],
  },
  run(args, ctx) {
    return runStrategic(args, ctx.workspace(), ctx.io, () => strategicPorts(ctx));
  },
};
