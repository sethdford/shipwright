import { expect, test } from "bun:test";

/** Where the options of the two commands that run agents are listed, and the files that only fill them in. */
const LISTS = [
  {
    file: "src/contexts/delivery/domain/loop-help.ts",
    name: "LoopOptions",
    parsers: /loop-(args|help)\.ts$/,
  },
  {
    file: "src/contexts/delivery/domain/pipeline-types.ts",
    name: "PipelineStartOptions",
    parsers: /pipeline-(args|types|help|start-defaults)\.ts$/,
  },
];

function fieldsOf(source: string, name: string): string[] {
  const body = new RegExp(`interface ${name} [^{]*\\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
  return [...body.matchAll(/^ {2}readonly (\w+)\??:/gm)].map((m) => m[1] ?? "");
}

/** `opts.name`, or `const { name } = opts` and `({ name }) =>`. */
const reads = (text: string, field: string): boolean =>
  new RegExp(
    `[oO]pt(?:ion)?s\\??\\.${field}\\b|[{,]\\s*${field}\\b[^{}]*\\}(?:\\s*=|\\s*:|\\))`,
  ).test(text);

for (const { file, name, parsers } of LISTS) {
  test(`some code acts on every option in ${name}`, async () => {
    const fields = fieldsOf(await Bun.file(file).text(), name);
    expect(fields.length).toBeGreaterThan(20);
    const files = [...new Bun.Glob("src/**/*.ts").scanSync()];
    const readers = files.filter((f) => !f.endsWith(".test.ts") && !parsers.test(f));
    const texts = await Promise.all(readers.map((f) => Bun.file(f).text()));
    // An option that is parsed and then forgotten looks to a person as if it worked.
    expect(fields.filter((field) => !texts.some((text) => reads(text, field)))).toEqual([]);
  });
}

test("an option that nothing reads is found", () => {
  expect(reads("if (opts.agents > 1) start();", "agents")).toBe(true);
  expect(reads("const { agents, roles } = opts;", "agents")).toBe(true);
  expect(reads("const agents = 1;", "agents")).toBe(false);
});
