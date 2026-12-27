import { expect, test } from "bun:test";
import { buildTranscriptMerkleTree, type TranscriptLeaf } from "./transcript-tree";

const leaf = (seq: number, digest: string): TranscriptLeaf => ({
  seq,
  actor: "builder",
  modelFamily: "anthropic",
  tool: "edit_file",
  target: "src/a.ts",
  digest,
  timestamp: `2026-12-19T00:00:0${seq}Z`,
});

test("the root covers every step of the run, in order", () => {
  const steps = [leaf(1, "aaa"), leaf(2, "bbb"), leaf(3, "ccc")];
  const tree = buildTranscriptMerkleTree(steps);
  expect(tree).toMatchObject({ leafCount: 3, modelFamilies: ["anthropic"] });
  expect(tree.root).toHaveLength(64);
  const changed = [leaf(1, "aaa"), leaf(2, "bad"), leaf(3, "ccc")];
  expect(buildTranscriptMerkleTree(changed).root).not.toBe(tree.root);
  expect(buildTranscriptMerkleTree(steps.toReversed()).root).not.toBe(tree.root);
  expect(buildTranscriptMerkleTree([]).leafCount).toBe(0);
});
