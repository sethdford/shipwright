/** How `checkpoint` reads its options. */
export function parseFlag(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === name && args[i + 1] !== undefined) return args[i + 1];
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
  }
  return undefined;
}

/** The age `checkpoint expire` was given; a refusal carries the word it could not accept. */
export type ExpireHoursArg = { ok: true; hours: number } | { ok: false; value: string };

/** 24 without the option. Only a finite number above 0 passes: expiring deletes files. */
export function readExpireHours(args: readonly string[]): ExpireHoursArg {
  if (!args.some((a) => a === "--hours" || a.startsWith("--hours="))) {
    return { ok: true, hours: 24 };
  }
  const value = parseFlag(args, "--hours") ?? "";
  const hours = Number(value);
  return Number.isFinite(hours) && hours > 0 ? { ok: true, hours } : { ok: false, value };
}
