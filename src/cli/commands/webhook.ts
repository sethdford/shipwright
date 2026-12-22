import { runWebhook } from "../../contexts/integrations";
import type { Command } from "../command";

export const webhookCommand: Command = {
  name: "webhook",
  aliases: [],
  summary: "GitHub Webhook Receiver and event dispatcher",
  usage: "shipwright webhook <status|secret|logs|process|help>",
  needs: {
    process: ["<event>", "<json>"],
  },
  notBuilt: {
    setup:
      "Add the webhook in the repository settings on GitHub, with the secret from `webhook secret show`.",
    test: 'Use "Redeliver" on the webhook page on GitHub.',
    stop: "Shipwright starts no webhook server; stop the program that runs yours.",
  },
  run(args, ctx) {
    return runWebhook(args, ctx.workspace(), ctx.io);
  },
};
