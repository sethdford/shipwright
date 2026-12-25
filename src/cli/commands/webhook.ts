import { runWebhook, WEBHOOK_EVENT } from "../../contexts/integrations";
import { wakeDaemon } from "../../contexts/orchestration";
import type { Command } from "../command";

export const webhookCommand: Command = {
  name: "webhook",
  aliases: [],
  summary: "GitHub's webhooks: wake the daemon at once when there may be new work",
  usage: "shipwright webhook <status|secret|logs|process|help>",
  needs: {
    process: ["<event>", "<json>"],
  },
  notBuilt: {
    setup:
      "Add the webhook in the repository settings on GitHub, with the secret from `webhook secret show`.",
    test: 'Use "Redeliver" on the webhook page on GitHub.',
    stop: "The dashboard receives the webhooks; remove the webhook on GitHub to stop them.",
  },
  run(args, ctx) {
    return runWebhook(
      args,
      ctx.workspace(),
      ({ wakes: _, ...data }) => wakeDaemon(ctx.daemon(), { type: WEBHOOK_EVENT, data }),
      ctx.io,
    );
  },
};
