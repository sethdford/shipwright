import { expect, test } from "bun:test";
import { join } from "node:path";
import { parse } from "yaml";
import { ROOT } from "./rule-catalog";

interface Step {
  readonly name?: string;
  readonly run?: string;
}
interface Workflow {
  readonly jobs?: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

async function stepsWithPrompts(): Promise<Step[]> {
  const folder = join(ROOT, ".github/workflows");
  const names = [...new Bun.Glob("*.yml").scanSync({ cwd: folder })];
  const files = await Promise.all(names.map((name) => Bun.file(join(folder, name)).text()));
  const steps = files.flatMap((text) =>
    Object.values((parse(text) as Workflow).jobs ?? {}).flatMap((job) => job.steps ?? []),
  );
  return steps.filter(({ run }) => /\bclaude (?:-p|--print) "\$/.test(run ?? ""));
}

// A workflow that builds a prompt puts text of issues or comments in it: marked as data, and without
// what a reader of the page cannot see (scripts/lib/untrusted.sh).
test("every workflow prompt that is built from variables wraps the text of others", async () => {
  const steps = await stepsWithPrompts();
  expect(steps.length).toBeGreaterThanOrEqual(2);
  const bare = steps.filter(({ run }) => !run?.includes("untrusted_block "));
  expect(bare.map((step) => step.name)).toEqual([]);
});
