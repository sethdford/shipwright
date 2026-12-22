import { anyOf } from "../../../shared/kernel/text";

// Error-like lines. Rules scoped to "error" search only these lines. Deliberately wider than
// "error|fail" so that a bare API message such as "invalid x-api-key" is still error-like.
const ERROR_LINE = anyOf(
  [
    /gh auth login/i,
    /error/i,
    /fail/i,
    /fatal/i,
    /exception/i,
    /::error::/i,
    /enoent/i,
    /eacces/i,
    /not found/i,
    /lockfile/i,
    /invalid/i,
    /unauthori[sz]ed/i,
    /forbidden/i,
    /denied/i,
    /overloaded/i,
    /rate[ _-]?limit/i,
    /timed? ?out/i,
    /(?:^|\D)[45]\d\d(?:\D|$)/i,
    /econn/i,
    /etimedout/i,
    /socket hang up/i,
    /unavailable/i,
    /authentication/i,
    /not logged in/i,
    /refus/i,
    /contaminat/i,
    /expired/i,
    /revoked/i,
    /could not resolve/i,
    /does not exist/i,
    /claude_code_oauth_token/i,
    /bad credentials/i,
    /gh_token/i,
    /not accessible/i,
  ],
  "i",
);

export function errorLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => ERROR_LINE.test(line))
    .join("\n");
}

/** The last line that looks like an error; the last non-empty line when there is none. */
export function lastErrorLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const errors = lines.filter((line) => ERROR_LINE.test(line));
  return errors.at(-1) ?? lines.at(-1) ?? "";
}

const ESC = "\u001b";
const BEL = "\u0007";

/** Normalizes OSC 8 hyperlinks, ANSI escapes, mid-line CR spinners, timestamps, and zero-width chars (#8674). */
export function normalizeFailureText(raw: string): string {
  const osc8 = new RegExp(`${ESC}\\]8;;[^${BEL}${ESC}]{0,512}(?:${BEL}|${ESC}\\\\)`, "g");
  const ansi = new RegExp(`${ESC}\\[[0-9;?]{0,32}[ -/]{0,4}[@-~]`, "g");
  const cleaned = raw
    .replace(osc8, "")
    .replace(ansi, "")
    .replace(/[\u200B-\u200D\uFEFF\u2060]+/g, "");
  return cleaned
    .split("\n")
    .map((line) => {
      const segments = line.split("\r").filter((s) => s.length > 0);
      const latest = segments.length > 0 ? (segments[segments.length - 1] ?? "") : "";
      return latest.replace(/^\[\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d\]\s+/, "");
    })
    .join("\n");
}
