import { describe, expect, test } from "bun:test";
import { extractFunctionSpecs } from "../contexts/quality";

describe("Project Groundtruth Wave 3: Live Repo Verification & Proof Soundness", () => {
  test("spec-synth-ast rejects post-division zero guard and accepts pre-division zero guard", () => {
    const postGuard = `export function bad(a: number, b: number) {\n  const r = a / b;\n  if (b === 0) return 0;\n  return r;\n}\n`;
    const preGuard = `export function good(a: number, b: number) {\n  if (b === 0) return 0;\n  return a / b;\n}\n`;
    const badSpec = extractFunctionSpecs(postGuard)[0];
    const goodSpec = extractFunctionSpecs(preGuard)[0];
    expect(badSpec?.divisions[0]?.guardedZero).toBe(false);
    expect(goodSpec?.divisions[0]?.guardedZero).toBe(true);
  });
});
