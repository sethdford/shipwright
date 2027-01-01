/** Changes that were really merged, with the issue that each one answers. They are others' code and stay out of the repository. */
import { z } from "zod";

export interface MergedChange {
  readonly id: string;
  readonly language: string;
  readonly request: string;
  /** The fix and its tests. */
  readonly diff: string;
}

/** SWE-rebench-V2 (CC BY 4.0). Nothing in it is newer than September 2025, so it shares no task with the public benchmark. */
export const SOURCE = {
  dataset: "nebius/SWE-rebench-V2",
  first: 2100,
  step: 4000,
  each: 50,
  parts: 8,
};

const Rows = z.object({
  rows: z.array(
    z.object({
      row: z.object({
        ...{ instance_id: z.string(), language: z.string(), problem_statement: z.string() },
        ...{ patch: z.string(), test_patch: z.string() },
      }),
    }),
  ),
});

export const changesOf = (json: unknown): readonly MergedChange[] =>
  Rows.parse(json).rows.map(({ row }) => ({
    ...{ id: row.instance_id, language: row.language, request: row.problem_statement },
    diff: `${row.patch.trimEnd()}\n${row.test_patch}`,
  }));

/** The same rows every time: some from every eighth of the set, and nobody chose them. */
export async function downloadChanges(): Promise<readonly MergedChange[]> {
  const offsets = Array.from({ length: SOURCE.parts }, (_, i) => SOURCE.first + i * SOURCE.step);
  const parts = offsets.map(async (offset) => {
    const query = { dataset: SOURCE.dataset, config: "default", split: "train" };
    const page = { offset: String(offset), length: String(SOURCE.each) };
    const url = `https://datasets-server.huggingface.co/rows?${new URLSearchParams({ ...query, ...page })}`;
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`the data set did not answer: ${answer.status}`);
    return changesOf(await answer.json());
  });
  return (await Promise.all(parts)).flat();
}
