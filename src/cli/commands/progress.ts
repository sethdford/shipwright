import { assessHistoryFile } from "../../contexts/delivery";
import type { Command } from "../command";

const usage = `USAGE
  shipwright progress assess --history FILE [--json]

DESCRIPTION
  Reads a build loop's iteration history and prints the progress verdict. Progress means
  test-signal movement; diff growth and new commits alone do not count.

EXIT CODES
  0  progressing, plateau or converged   3  stalled   1  could not read or assess (treat as no progress)   2  usage error`;

export const progressCommand: Command = {
  name: "progress",
  aliases: [],
  summary: "Assess a build loop's progress from its iteration history (W2-05)",
  usage,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === "--help" || sub === "-h") {
      ctx.io.out(usage);
      return sub === undefined ? 2 : 0;
    }
    if (sub !== "assess") {
      ctx.io.err(`✗ unknown subcommand: ${sub}`);
      return 2;
    }
    const json = rest.includes("--json");
    const at = rest.indexOf("--history");
    const path = at === -1 ? undefined : rest[at + 1];
    if (path === undefined || path.startsWith("--")) {
      ctx.io.err("✗ --history FILE is required");
      return 2;
    }
    const result = await assessHistoryFile(ctx.files(), path);
    if (!result.ok) {
      ctx.io.err(`✗ ${result.reason}`);
      return 1;
    }
    const line = {
      kind: result.verdict.kind,
      reasons: result.verdict.reasons,
      iterations: result.iterations,
    };
    ctx.io.out(json ? JSON.stringify(line) : `${line.kind}: ${line.reasons.join("; ")}`);
    return result.verdict.kind === "stalled" ? 3 : 0;
  },
};
