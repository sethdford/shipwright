const MIN_LINES = 4;

export interface SourceText {
  readonly path: string;
  readonly text: string;
}

/** Functions at the top of a file. The formatter puts their last brace at the start of a line. */
const TOP_FUNCTION =
  /^(?:export )?(?:(?:async )?function (\w+)|const (\w+) = (?:async )?(?=[(<\w][^\n]*(?:=>|\($)))[^\n]*(?:\n(?!\}|\S+.*;$).*)*\n\}/gm;
const WORD = /\/\/.*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|[\w$]+|[^\s\w]/g;
/** Parameters, `const` and `let`, and the parameter of an arrow function. */
const OWN_NAME = /[(,{]\s*(\w+)\??\s*:|\b(?:const|let) (\w+)|\(?\b(\w+)\)? =>/g;

/** A function without layout, comments and types of its own names: a renamed copy is a copy. */
function shapeOf(name: string, code: string): string {
  const names = [...code.matchAll(OWN_NAME)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  const own = new Map([name, ...names].map((word, i) => [word, `#${i}`]));
  const words = (code.match(WORD) ?? []).filter(
    (word) => !/^\/[/*]|^(export|readonly)$/.test(word),
  );
  return words
    .map((word, i) => (words[i - 1] === "." ? word : (own.get(word) ?? word)))
    .filter((word) => word !== ",")
    .join(" ");
}

/** Groups of functions in different files that do the same, as `path#name`. */
export function copiedFunctions(sources: readonly SourceText[]): readonly (readonly string[])[] {
  const byShape = new Map<string, string[]>();
  for (const { path, text } of sources) {
    for (const match of text.matchAll(TOP_FUNCTION)) {
      const [code, name = match[2] ?? ""] = match;
      if (code.split("\n").length < MIN_LINES) continue;
      const shape = shapeOf(name, code);
      byShape.set(shape, [...(byShape.get(shape) ?? []), `${path}#${name}`]);
    }
  }
  return [...byShape.values()].filter(
    (group) => new Set(group.map((place) => place.split("#")[0])).size > 1,
  );
}
