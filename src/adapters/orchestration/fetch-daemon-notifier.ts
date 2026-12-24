import type { DaemonNotifier } from "../../contexts/orchestration";

const TIMEOUT_MS = 10_000;

type Post = (url: string, init: RequestInit) => Promise<Response>;

/** Posts `{ text }` (the Slack incoming-webhook shape) to `notifications.slack_webhook`. */
export class FetchDaemonNotifier implements DaemonNotifier {
  constructor(private readonly post: Post = fetch) {}

  async notify(webhookUrl: string, text: string): Promise<void> {
    if (!/^https?:\/\//.test(webhookUrl)) return;
    try {
      const res = await this.post(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await res.body?.cancel();
    } catch {
      // A notice that does not arrive must not stop the daemon; the journal still has the event.
    }
  }
}
