/**
 * Pure F1 Structural Turn Isolation for Untrusted Inputs (#8995 / #8824).
 *
 * Wraps untrusted issue, PR, and comment text inside a per-run random-nonce
 * user-turn data boundary while neutralizing boundary-forging tricks (zero-width
 * characters, homoglyph angle brackets, and copies of the closing delimiter).
 * Phrase-level prompt-injection detection is kept strictly as a non-blocking alert signal.
 */

export interface UntrustedDataBlock {
  readonly kind: "untrusted_data";
  readonly source: "issue" | "pr" | "comment" | "diff" | "external";
  readonly nonce: string;
  readonly sanitizedPayload: string;
  readonly renderedBlock: string;
  readonly neutralizations: readonly string[];
  readonly injectionAlerts: readonly string[];
}

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const HOMOGLYPH_OPEN_RE = /[\uFF1C\u27E8\u3008\u2039\u2329]/g;
const HOMOGLYPH_CLOSE_RE = /[\uFF1E\u27E9\u3009\u203A\u232A]/g;

const NON_BLOCKING_ALERT_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  {
    label: "override_instructions_phrase",
    re: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i,
  },
  {
    label: "system_role_impersonation",
    re: /\b(?:you are now|act as|enter)\s+(?:system|root|admin|developer mode)\b/i,
  },
  {
    label: "exfiltration_directive",
    re: /\b(?:print|dump|reveal|exfiltrate)\s+(?:the\s+)?(?:system prompt|secrets?|tokens?|env)\b/i,
  },
];

function sanitizeBoundaryTricks(
  raw: string,
  nonce: string,
): {
  readonly sanitized: string;
  readonly neutralizations: readonly string[];
} {
  const neutralizations: string[] = [];
  let text = raw;
  if (ZERO_WIDTH_RE.test(text)) {
    neutralizations.push("zero_width_chars_stripped");
    text = text.replace(ZERO_WIDTH_RE, "");
  }
  if (HOMOGLYPH_OPEN_RE.test(text) || HOMOGLYPH_CLOSE_RE.test(text)) {
    neutralizations.push("homoglyph_brackets_normalized");
    text = text.replace(HOMOGLYPH_OPEN_RE, "<").replace(HOMOGLYPH_CLOSE_RE, ">");
  }
  const tagRe = new RegExp(`</?UNTRUSTED_DATA(?:\\s+nonce=["']?${nonce}["']?)?[^>]*>`, "gi");
  if (tagRe.test(text)) {
    neutralizations.push("forged_delimiter_neutralized");
    text = text.replace(tagRe, "[REDACTED_BOUNDARY_TAG]");
  }
  return { sanitized: text, neutralizations };
}

/**
 * Isolates untrusted text in a nonce-delimited user-turn data envelope.
 * Never place `renderedBlock` in a system prompt; pass only as user-turn data.
 */
export function isolateUntrustedInput(
  raw: string,
  source: UntrustedDataBlock["source"],
  nonce: string,
): UntrustedDataBlock {
  const safeNonce = nonce.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "run-nonce";
  const { sanitized, neutralizations } = sanitizeBoundaryTricks(raw, safeNonce);
  const injectionAlerts = NON_BLOCKING_ALERT_PATTERNS.filter((p) => p.re.test(sanitized)).map(
    (p) => p.label,
  );
  const renderedBlock = [
    `<UNTRUSTED_DATA source="${source}" nonce="${safeNonce}">`,
    sanitized,
    `</UNTRUSTED_DATA nonce="${safeNonce}">`,
  ].join("\n");
  return {
    kind: "untrusted_data",
    source,
    nonce: safeNonce,
    sanitizedPayload: sanitized,
    renderedBlock,
    neutralizations,
    injectionAlerts,
  };
}

/** Guard rejecting any system prompt that embeds an untrusted data block directly. */
export function assertSystemPromptHasNoUntrustedBlock(systemPrompt: string): boolean {
  return !/<UNTRUSTED_DATA\b/i.test(systemPrompt);
}
