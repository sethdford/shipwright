/** What of a change counts toward the size limit of the merge rule (ADR-0097). */
import { isTestFile } from "../../../shared/kernel/test-path";

/** One file of a change, as git counts it. `null` lines: git can't count them, as in a binary file. */
export interface ChangedFile {
  readonly path: string;
  /** Where the file was before, when git sees a rename. */
  readonly oldPath?: string;
  readonly added: number | null;
  readonly deleted: number | null;
  /** The base branch says so (`linguist-generated` in `.gitattributes`), never the change itself. */
  readonly generated?: boolean;
}

export interface CountedSize {
  readonly files: number;
  readonly lines: number;
  /** The generated docs, when the change has any: they don't count, and no test covers them. */
  readonly generated?: readonly string[];
}

/** Only text for readers: the mark on a file of code changes nothing. */
export const isDocPath = (path: string): boolean => /\.(?:md|mdx|txt)$/i.test(path);

const pathsOf = (f: ChangedFile): string[] => (f.oldPath ? [f.oldPath, f.path] : [f.path]);

const isGeneratedDoc = (f: ChangedFile): boolean =>
  f.generated === true && pathsOf(f).every(isDocPath);

/** A file that takes no place in the limit; lines that a test loses still do. */
const isTest = (f: ChangedFile): boolean => pathsOf(f).every(isTestFile);

/** The files and lines that the limit is about, or null when git can't count the lines of one. */
export function countedSize(change: readonly ChangedFile[]): CountedSize | null {
  let files = 0;
  let lines = 0;
  const generated = change.filter(isGeneratedDoc).flatMap(pathsOf);
  for (const f of change) {
    if (isGeneratedDoc(f)) continue;
    if (f.added === null || f.deleted === null) return null;
    lines += f.deleted;
    if (isTest(f)) continue;
    lines += f.added;
    files += pathsOf(f).length;
  }
  return generated.length > 0 ? { files, lines, generated } : { files, lines };
}

/** The files whose behaviour tests can cover: all but the generated docs. */
export const notGenerated = (files: readonly string[], size: CountedSize): readonly string[] =>
  files.filter((f) => !size.generated?.includes(f));
