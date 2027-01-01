/** Takes one piece of a finished change out again, as if the work on it had been forgotten. Pure. */
import { isTestPath } from "../../../src/shared/kernel/test-path";

export interface Piece {
  readonly file: string;
  /** First line of the piece in the finished file, and how many lines it has there; none for a pure deletion. */
  readonly line: number;
  readonly count: number;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

const CODE = /\.[cm]?tsx?$/;
/** Lines whose loss changes nothing that runs. */
const SAYS_ONLY =
  /^\s*(?:$|\/\/|\/\*|\*|import\b|export (?:type|interface)\b|(?:readonly )?\w+\??: [\w<>[\]| ]+;$|[{}()[\];,]+$)/;

const does = (lines: readonly string[]): boolean => lines.some((line) => !SAYS_ONLY.test(line));

/** The pieces of a `git diff -U0`: each hunk in code that is no test and that does something. */
export function piecesOf(diff: string): readonly Piece[] {
  return diff.split(/^(?=diff --git )/m).flatMap((part) => {
    const file = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1] ?? "";
    if (!CODE.test(file) || isTestPath(file)) return [];
    return part
      .split(/^(?=@@ )/m)
      .slice(1)
      .flatMap((hunk) => pieceOf(file, hunk) ?? []);
  });
}

function pieceOf(file: string, hunk: string): Piece | null {
  const at = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(hunk);
  if (!at) return null;
  const lines = hunk.split("\n").slice(1);
  const signed = (sign: string) =>
    lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1));
  const [before, after] = [signed("-"), signed("+")];
  if (!does([...before, ...after])) return null;
  return { ...{ file, before, after }, line: Number(at[1]), count: Number(at[2] ?? 1) };
}

/** The finished file without the piece: its old lines are back. */
export function without(content: string, piece: Piece): string {
  const lines = content.split("\n");
  // Git names the line above when nothing was added.
  const start = piece.count === 0 ? piece.line : piece.line - 1;
  return lines.toSpliced(start, piece.count, ...piece.before).join("\n");
}
