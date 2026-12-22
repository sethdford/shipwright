import { trimEndChars } from "../../../shared/kernel/text";

/**
 * Finds commands that destroy a machine or a working tree (F1, pure). It is a deny list: a hit is
 * always refused, but the absence of a hit does not make a command safe.
 */
export interface DestructiveFinding {
  /** `system`: wipes a disk, the root, a system folder or the home folder. `workdir`: wipes the current folder. */
  readonly scope: "system" | "workdir";
  readonly reason: string;
  readonly command: string;
}

const SYSTEM_DIR =
  "bin|boot|dev|etc|home|lib|lib64|opt|root|sbin|srv|sys|usr|var|Users|System|Library|Applications|Volumes";
const SYSTEM_TARGET = new RegExp(
  `^(?:/|~|\\$HOME|\\$\\{HOME\\}|/(?:${SYSTEM_DIR})|/(?:home|Users)/[^/]+)(?:/|/\\*|/\\.\\*)?$|^/\\*$`,
);
const WORKDIR_TARGET = /^(?:\*|\.\.?(?:\/\*?)?|\.\/\.\*|\.git\/?)$/;

const FIXED_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bmkfs(?:\.\w+)?\s+\S/, "formats a disk"],
  [/\bdd\b[^\n;|&]*\bof=\/dev\/(?:sd|hd|vd|nvme|disk|rdisk|mapper)/, "overwrites a disk"],
  [/>\s*\/dev\/(?:sd|hd|vd|nvme|disk|rdisk)/, "overwrites a disk"],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, "is a fork bomb"],
  [/\bfind\s+(?:\/|~|\$HOME)\s[^\n;|]*-delete\b/, "deletes everything under a root folder"],
];

const RECURSIVE_TOOL =
  /(?:^|[\s;&|("'`])(rm|chmod|chown)\s+([^\n;&|)"'`]*(?:["'][^"'\n]*["'][^\n;&|)"'`]*)*)/g;

function recursiveFinding(tool: string, rawArgs: string): DestructiveFinding | null {
  const words = rawArgs
    .split(/\s+/)
    .map((w) => trimEndChars(w, `"',`).replace(/^["']+/, ""))
    .filter(Boolean);
  const flags = words.filter((w) => w.startsWith("-"));
  const recursive = flags.some(
    (f) => f === "--recursive" || (/^-[A-Za-z]+$/.test(f) && /[rR]/.test(f)),
  );
  if (!recursive) return null;
  const targets = words.filter((w) => !w.startsWith("-"));
  const command = `${tool} ${words.join(" ")}`;
  const system = targets.find((t) => SYSTEM_TARGET.test(t));
  if (system) return { scope: "system", reason: `recursively changes ${system}`, command };
  if (tool !== "rm") return null;
  const work = targets.find((t) => WORKDIR_TARGET.test(t));
  return work ? { scope: "workdir", reason: `recursively deletes ${work}`, command } : null;
}

/** Returns the first destructive command in the text, preferring the ones that hit the whole system. */
export function findDestructiveCommand(text: string): DestructiveFinding | null {
  for (const [pattern, reason] of FIXED_PATTERNS) {
    const hit = pattern.exec(text);
    if (hit) return { scope: "system", reason, command: hit[0].trim() };
  }
  let workdir: DestructiveFinding | null = null;
  for (const m of text.matchAll(RECURSIVE_TOOL)) {
    const found = recursiveFinding(m[1] ?? "", m[2] ?? "");
    if (found?.scope === "system") return found;
    workdir ??= found;
  }
  return workdir;
}
