/**
 * Pure domain logic for `shipwright webhook` (F1 — zero I/O).
 */

export interface WebhookEventSummary {
  readonly event: string;
  readonly action: string;
  readonly repository: string;
  readonly issueNumber?: number;
  readonly label?: string;
  readonly shouldDispatch: boolean;
}

export function isValidRepoSlug(repo: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.trim());
}

export function generateHexSecret(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function parseWebhookEvent(
  eventType: string,
  payloadRaw: string,
  triggerLabel = "shipwright",
): WebhookEventSummary | null {
  try {
    const data = JSON.parse(payloadRaw) as {
      action?: string;
      issue?: { number?: number };
      label?: { name?: string };
      repository?: { full_name?: string };
    };
    const action = data.action ?? "";
    const label = data.label?.name;
    const issueNumber = data.issue?.number;
    const repository = data.repository?.full_name ?? "unknown/repo";
    const shouldDispatch =
      eventType === "issues" &&
      action === "labeled" &&
      label === triggerLabel &&
      typeof issueNumber === "number";
    return {
      event: eventType,
      action,
      repository,
      ...(typeof issueNumber === "number" ? { issueNumber } : {}),
      ...(label ? { label } : {}),
      shouldDispatch,
    };
  } catch {
    return null;
  }
}
