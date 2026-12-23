/** `--name value` options of the record tools. An unknown or empty option throws. */
export function readFlags<K extends string>(
  args: readonly string[],
  names: readonly K[],
): Partial<Record<K, string>> {
  const flags: Partial<Record<K, string>> = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = names.find((n) => `--${n}` === args[i]);
    const value = args[i + 1];
    if (!name || !value) throw new Error(`unknown or empty option: ${args[i]}`);
    flags[name] = value;
  }
  return flags;
}
