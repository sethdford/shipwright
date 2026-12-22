import { runArchitecture } from "../../contexts/quality";
import type { Command } from "../command";

export const architectureCommand: Command = {
  name: "architecture",
  aliases: [],
  summary: "Build, validate, and evolve the repository architecture model",
  usage: "shipwright architecture <build|validate|evolve> [args]",
  moreFlags: ["--save", "--json", "--markdown", "--md"],
  run(args, ctx) {
    return runArchitecture(args, ctx.version, ctx.architecture(), ctx.io);
  },
};
