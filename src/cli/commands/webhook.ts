import { runWebhook } from "../../contexts/integrations";
import type { Command } from "../command";

export const webhookCommand: Command = {
  name: "webhook",
  aliases: [],
  summary: "GitHub Webhook Receiver and event dispatcher",
  usage: "shipwright webhook <status|secret|stop|logs|setup|test|process|help>",
  run(args, ctx) {
    return runWebhook(args, ctx.workspace(), ctx.io);
  },
};
