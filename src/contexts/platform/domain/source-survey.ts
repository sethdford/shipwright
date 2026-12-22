/** What the files of a repository tell without running them: size, functions, names. Pure (F1). */
export interface RepoFile {
  readonly path: string;
  readonly text: string;
}

export interface SourceSurvey {
  readonly sources: readonly RepoFile[];
  readonly tests: readonly RepoFile[];
  readonly lines: number;
  readonly functions: number;
}

/** How each language starts a function, with the name as the first group. */
const SCRIPT = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+(\w+)/gm,
  /^(?:export\s+)?const\s+(\w+)[^=\n]*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)[^=\n]*=>/gm,
];
const FUNCTIONS: Readonly<Record<string, readonly RegExp[]>> = {
  sh: [/^\s*(?:function\s+)?(\w+)\s*\(\)\s*\{/gm],
  ts: SCRIPT,
  tsx: SCRIPT,
  js: SCRIPT,
  jsx: SCRIPT,
  mjs: SCRIPT,
  py: [/^\s*(?:async\s+)?def\s+(\w+)/gm],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/gm],
  rs: [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/gm],
  rb: [/^\s*def\s+(?:self\.)?(\w+)/gm],
};
const TEST = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.\w+$|(^|\/)test_\w+\.py$/;

const extension = (path: string): string => /\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
const baseName = (path: string): string => path.split("/").at(-1) ?? path;
export const isSource = (path: string): boolean => extension(path) in FUNCTIONS;

function functionsOf({ path, text }: RepoFile): readonly string[] {
  const starts = FUNCTIONS[extension(path)] ?? [];
  return starts.flatMap((re) => [...text.matchAll(re)].map((m) => m[1] ?? ""));
}

const lineCount = (text: string): number =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

export function surveySources(files: readonly RepoFile[]): SourceSurvey {
  const code = files.filter((f) => isSource(f.path));
  const sources = code.filter((f) => !TEST.test(f.path));
  return {
    sources,
    tests: code.filter((f) => TEST.test(f.path)),
    lines: sources.reduce((sum, f) => sum + lineCount(f.text), 0),
    functions: sources.reduce((sum, f) => sum + functionsOf(f).length, 0),
  };
}

/** Functions whose name occurs nowhere but where they are written. */
export function neverMentioned(files: readonly RepoFile[]): readonly string[] {
  const mentions = new Map<string, number>();
  for (const { text } of files) {
    for (const [word] of text.matchAll(/\w+/g)) mentions.set(word, (mentions.get(word) ?? 0) + 1);
  }
  const alone = (name: string) => mentions.get(name) === 1 && name !== "main" && name !== "init";
  return surveySources(files).sources.flatMap((file) =>
    functionsOf(file)
      .filter(alone)
      .map((name) => `${file.path}: ${name}`),
  );
}

/** Declared packages that no other file names, neither in an import nor in a script. */
export function unusedPackages(files: readonly RepoFile[]): {
  readonly declared: number;
  readonly unused: readonly string[];
} {
  const manifest = files.find((f) => f.path === "package.json");
  if (!manifest) return { declared: 0, unused: [] };
  const { dependencies, devDependencies, scripts } = JSON.parse(manifest.text);
  const names = Object.keys({ ...dependencies, ...devDependencies });
  const others = files.filter((f) => !/(^|\/)(package\.json|bun\.lock|.*-lock\..*)$/.test(f.path));
  const texts = [JSON.stringify(scripts ?? {}), ...others.map((f) => f.text)];
  // Type packages are used by the compiler, without being named.
  const unused = names.filter(
    (name) => !name.startsWith("@types/") && !texts.some((text) => text.includes(name)),
  );
  return { declared: names.length, unused };
}

const STYLES = {
  kebab: /^[a-z0-9]+(-[a-z0-9]+)+$/,
  snake: /^_*[a-z0-9]+(_[a-z0-9]+)+$/,
  camel: /^[a-z]+[a-z0-9]*([A-Z][a-zA-Z0-9]*)+$/,
  pascal: /^[A-Z][a-zA-Z0-9]*$/,
};
const styleOf = (path: string): string | undefined => {
  const stem = baseName(path).split(".")[0] ?? "";
  return Object.entries(STYLES).find(([, re]) => re.test(stem))?.[0];
};
const CLEAR_MAJORITY = 0.8;

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): readonly (readonly T[])[] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

/** Names with spaces, and names in another style than nearly all files of that kind have. */
export function oddNames(files: readonly RepoFile[]): readonly string[] {
  const { sources } = surveySources(files);
  const odd = groupBy(sources, (f) => extension(f.path)).flatMap((kind) => {
    const styled = kind.filter((f) => styleOf(f.path));
    const [most = []] = groupBy(styled, (f) => styleOf(f.path) ?? "");
    const isStyle = most.length > 0 && most.length / styled.length >= CLEAR_MAJORITY;
    return isStyle ? styled.filter((f) => !most.includes(f)) : [];
  });
  const spaced = files.filter((f) => /\s/.test(baseName(f.path)));
  return [...new Set([...spaced, ...odd].map((f) => f.path))];
}

/** What a repository with code should have, and this one does not. */
export function missingParts(files: readonly RepoFile[]): readonly string[] {
  const { sources, tests } = surveySources(files);
  const has = (re: RegExp) => files.some((f) => re.test(f.path));
  return [
    ...(has(/^readme(\.\w+)?$/i) ? [] : ["README"]),
    ...(has(/^\.gitignore$/) ? [] : [".gitignore"]),
    ...(sources.length > 0 && tests.length === 0 ? ["tests"] : []),
  ];
}
