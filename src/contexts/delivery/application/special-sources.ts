/** Which changed files the contract and hardware checks read, and what a change adds to their findings. */
import { type TargetLanguage, verifyHwOrContractArtifact } from "../../quality";

const LANGUAGES: readonly (readonly [RegExp, TargetLanguage])[] = [
  [/\.sol$/i, "solidity"],
  [/\.s?vh?$/i, "verilog"],
  [/\.rs$/i, "rust-nostd"],
];
/** Tests and vendored code do not run on the chain or the chip as part of this change. */
const LEFT_OUT: readonly RegExp[] = [
  /(?:^|\/)(?:tests?|testbench|tb|mocks?|node_modules|vendor)\//i,
  /(?:^|\/)lib\/.*\.sol$/i,
  /\.t\.sol$/i,
  /_tb\.s?v$/i,
];

export function specialLanguage(path: string): TargetLanguage | null {
  if (LEFT_OUT.some((r) => r.test(path))) return null;
  return LANGUAGES.find(([ending]) => ending.test(path))?.[1] ?? null;
}

/** The files that can say `#![no_std]` for a Rust source: itself, and the roots of its crate. */
export function crateRoots(path: string): string[] {
  const src = path.lastIndexOf("src/");
  const dir = src < 0 ? "" : path.slice(0, src + 4);
  return [...new Set([path, `${dir}lib.rs`, `${dir}main.rs`])];
}

export const saysNoStd = (source: string): boolean =>
  source.split("\n").some((l) => l.trimStart().startsWith("#![") && /\bno_std\b/.test(l));

const findingsIn = (path: string, language: TargetLanguage, source: string | null) =>
  source?.trim() ? verifyHwOrContractArtifact({ filePath: path, language, source }).findings : [];

/** Findings that the file has now and did not have on the base, however often. */
export function newFindings(
  path: string,
  language: TargetLanguage,
  now: string | null,
  before: string | null,
): string[] {
  const old = [...findingsIn(path, language, before)];
  return findingsIn(path, language, now)
    .filter((f) => {
      const at = old.indexOf(f);
      if (at >= 0) old.splice(at, 1);
      return at < 0;
    })
    .map((f) => `${path}: ${f}`);
}
