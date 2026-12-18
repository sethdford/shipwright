/** Thin CLI command for `shipwright auth`. */
import { runAuth } from "../../contexts/integrations";
import type { Command } from "../command";

export const authCommand: Command = {
  name: "auth",
  aliases: [],
  summary: "Manage GitHub OAuth & multi-user authentication credentials",
  usage: "shipwright auth <login|logout|status|users|switch|token|user|help> [args]",
  run(args, ctx) {
    return runAuth(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
