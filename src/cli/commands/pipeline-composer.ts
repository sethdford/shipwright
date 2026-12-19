import { runPipelineComposer } from "../../contexts/delivery";
import type { Command } from "../command";

export const pipelineComposerCommand: Command = {
  name: "pipeline-composer",
  aliases: [],
  summary: "Compose, insert, downgrade, estimate, and validate dynamic pipelines",
  usage: "shipwright pipeline-composer <create|insert|downgrade|estimate|validate|help>",
  run(args, ctx) {
    return runPipelineComposer(args, ctx.io);
  },
};
