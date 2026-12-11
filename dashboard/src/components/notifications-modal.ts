// Notification settings dialog (opened from the account menu).

import * as api from "../core/api";
import { h } from "./ui/dom";
import { confirmDialog, openDialog } from "./ui/dialog";
import { toast } from "./ui/toast";

function getVal(id: string): string {
  return (document.getElementById(id) as HTMLInputElement)?.value || "";
}

function setVal(id: string, value: string): void {
  const el = document.getElementById(id) as HTMLInputElement;
  if (el) el.value = value;
}

function checked(id: string): boolean {
  return (
    (document.getElementById(id) as HTMLInputElement | null)?.checked === true
  );
}

export function setupNotificationsModal(): void {
  document
    .getElementById("open-notifications")
    ?.addEventListener("click", () => {
      openDialog("notifications-modal");
      loadWebhookList();
    });
  document
    .getElementById("notif-add-webhook")
    ?.addEventListener("click", addWebhook);
  const testBtn = document.getElementById("notif-test-btn");
  testBtn?.addEventListener("click", () => {
    testBtn.textContent = "Sending\u2026";
    const reset = (text: string) => {
      testBtn.textContent = text;
      setTimeout(() => (testBtn.textContent = "Send test"), 2000);
    };
    api
      .testNotification()
      .then(() => reset("Sent"))
      .catch(() => reset("Failed"));
  });
}

function addWebhook(): void {
  const url = getVal("notif-webhook-url").trim();
  if (!url) return;
  const events: string[] = [];
  if (checked("notif-evt-all")) events.push("all");
  else {
    if (checked("notif-evt-completed")) events.push("pipeline.completed");
    if (checked("notif-evt-failed")) events.push("pipeline.failed");
    if (checked("notif-evt-alert")) events.push("alert");
  }
  api
    .addWebhook(
      url,
      getVal("notif-webhook-label").trim() || undefined,
      events.length ? events : undefined,
    )
    .then(() => {
      setVal("notif-webhook-url", "");
      setVal("notif-webhook-label", "");
      loadWebhookList();
    })
    .catch((err) =>
      toast("Could not add the webhook: " + String(err), "error"),
    );
}

function loadWebhookList(): void {
  const container = document.getElementById("notif-webhook-list");
  if (!container) return;
  const note = (text: string) =>
    container.replaceChildren(h("p", { class: "state-body", text }));
  note("Loading\u2026");
  api
    .fetchNotificationConfig()
    .then((config) => {
      if (!config.webhooks || config.webhooks.length === 0)
        return note("No webhooks configured.");
      container.replaceChildren(
        ...config.webhooks.map((w) =>
          h(
            "div",
            { class: "webhook-item" },
            h("span", { class: "webhook-label", text: w.label }),
            h("span", {
              class: "webhook-url",
              text: w.url.length > 50 ? w.url.slice(0, 50) + "\u2026" : w.url,
            }),
            h("span", { class: "webhook-events", text: w.events.join(", ") }),
            h("button", {
              type: "button",
              class: "btn sm danger",
              text: "Remove",
              "aria-label": "Remove webhook " + w.label,
              onclick: () => void removeWebhook(w.label, w.url),
            }),
          ),
        ),
      );
    })
    .catch(() => note("Could not load the notification config."));
}

async function removeWebhook(label: string, url: string): Promise<void> {
  const ok = await confirmDialog({
    title: `Remove the ${label || "unnamed"} webhook?`,
    body: `${url} stops receiving notifications. You can add it again later.`,
    confirmLabel: "Remove webhook",
    danger: true,
  });
  if (!ok) return;
  api
    .removeWebhook(url)
    .then(loadWebhookList)
    .catch((err) =>
      toast("Could not remove the webhook: " + String(err), "error"),
    );
}
