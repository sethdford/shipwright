const cache = new Map<string, RegExp>();

const WILDCARDS: ReadonlyMap<string, string> = new Map([
  ["**/", "(?:.*/)?"],
  ["**", ".*"],
  ["*", "[^/]*"],
  ["?", "[^/]"],
]);

function toRegExp(glob: string): RegExp {
  const pattern = glob.replace(
    /\*\*\/|\*\*|[*?.+^${}()|[\]\\]/g,
    (found) => WILDCARDS.get(found) ?? `\\${found}`,
  );
  return new RegExp(`^${pattern}$`);
}

/**
 * Matches a repository-relative path against a glob: `**` crosses directories, `*` and `?` do not.
 * A glob that ends with `/` matches everything under that directory.
 */
export function globMatch(glob: string, path: string): boolean {
  const g = glob.endsWith("/") ? `${glob}**` : glob;
  let re = cache.get(g);
  if (re === undefined) {
    re = toRegExp(g);
    cache.set(g, re);
  }
  return re.test(path);
}

export function anyGlobMatches(globs: readonly string[], paths: readonly string[]): boolean {
  return globs.some((g) => paths.some((p) => globMatch(g, p)));
}
