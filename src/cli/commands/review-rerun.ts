import { runReviewRerun } from "../../contexts/quality";
import type { Command } from "../command";

export const reviewRerunCommand: Command = {
  name: "review-rerun",
  aliases: ["rr"],
  summary: "SHA-deduped canonical PR review rerun writer",
  usage: "shipwright review-rerun <request|check|wait> [args]",
  run(args, ctx) {
    return runReviewRerun(args, ctx.reviewRerun(), ctx.io);
  },
};
