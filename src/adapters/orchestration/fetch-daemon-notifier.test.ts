import { describe, expect, test } from "bun:test";
import { FetchDaemonNotifier } from "./fetch-daemon-notifier";

describe("FetchDaemonNotifier", () => {
  test("posts the text as JSON, and never throws", async () => {
    const sent: { url: string; body: unknown }[] = [];
    const post = async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("ok");
    };
    await new FetchDaemonNotifier(post).notify("https://hooks.example/x", "paused");
    expect(sent).toEqual([{ url: "https://hooks.example/x", body: { text: "paused" } }]);

    const failing = async (): Promise<Response> => {
      throw new Error("offline");
    };
    await new FetchDaemonNotifier(failing).notify("https://hooks.example/x", "paused");
    await new FetchDaemonNotifier(post).notify("file:///etc/passwd", "no");
    expect(sent).toHaveLength(1);
  });
});
