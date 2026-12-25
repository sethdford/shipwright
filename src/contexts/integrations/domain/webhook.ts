/** What a webhook from GitHub means for this machine's daemon (F1: pure). */

export interface WebhookSummary {
  readonly event: string;
  readonly action: string;
  readonly repository: string;
  readonly issue?: number;
  readonly label?: string;
  /** Whether the daemon may now find something to do that it did not find before. */
  readonly wakes: boolean;
}

/**
 * The daemon alone decides what to start, with the label and the gates of its own settings. So
 * this list names every event after which its next look at GitHub can end differently: an issue
 * that got ready, one that no longer blocks another, or a pull request that a person has merged.
 */
const WAKING: Readonly<Record<string, readonly string[]>> = {
  issues: ["opened", "reopened", "labeled", "unlabeled", "closed"],
  pull_request: ["closed"],
};

export function generateHexSecret(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Fields = Readonly<Record<string, unknown>>;

const asFields = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};

const asLine = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";

function parseObject(raw: string): Fields | null {
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Fields)
      : null;
  } catch {
    return null;
  }
}

/** Null when the payload is not a JSON object. */
export function parseWebhookEvent(eventType: string, payload: string): WebhookSummary | null {
  const data = parseObject(payload);
  if (data === null) return null;
  const event = asLine(eventType).toLowerCase();
  const action = asLine(data.action);
  const { number } = asFields(data.issue ?? data.pull_request);
  const label = asLine(asFields(data.label).name);
  return {
    event,
    action,
    repository: asLine(asFields(data.repository).full_name),
    ...(Number.isInteger(number) ? { issue: Number(number) } : {}),
    ...(label === "" ? {} : { label }),
    wakes: Object.hasOwn(WAKING, event) && (WAKING[event] ?? []).includes(action),
  };
}
