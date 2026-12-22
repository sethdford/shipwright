/** Thin CLI command for `shipwright diff-verify`. */
import { runDiffVerify } from "../../contexts/quality";
import type { Command } from "../command";

export const diffVerifyCommand: Command = {
  name: "diff-verify",
  aliases: [],
  summary: "Differential behavior prover comparing probe output between base ref and head",
  usage: "shipwright diff-verify [--base REF] [--ignore-whitespace] [--json] -- <probe-cmd...>",
  moreFlags: ["--max-slowdown-pct <n>", "--timeout-ms <n>"],
  async run(args, ctx) {
    return runDiffVerify(args, ctx.diffVerify(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
