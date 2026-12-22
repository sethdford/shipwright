/** One-line values in the front matter of the state files, which people and scripts also read. */

/** Quoted so that quotes and line breaks survive, and no line of the text can pose as a field. */
export const quoteField = (value: string): string => JSON.stringify(value);

/** The value of `key`, or undefined when the front matter has no such line. */
export function readField(md: string, key: string): string | undefined {
  const raw = new RegExp(`^${key}:[ \\t]*(.*?)[ \\t\\r]*$`, "m").exec(md)?.[1];
  if (raw === undefined || !raw.startsWith('"')) return raw;
  try {
    return String(JSON.parse(raw));
  } catch {
    // Written by hand, or by a version that left some characters as they were.
    return raw.replace(/(?:^")|(?:"$)/g, "");
  }
}
