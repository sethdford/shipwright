/** What the pipeline asks of git and the repository to format a change, and only that change. */
export interface PipelineFormatPort {
  /** The repo's own formatter (`format`) and test-file rules (`arch:tests <file...>`), or "". */
  detectFormatCmd?(cwd: string): Promise<string>;
  detectTestRulesCmd?(cwd: string): Promise<string>;
  /** The quick checks a build has to pass (`check:build`), or "". */
  detectBuildCheckCmd?(cwd: string): Promise<string>;
  /** What writes the generated files of the repo (`generate`), or "" when it marks no file as generated. */
  detectGenerateCmd?(cwd: string): Promise<string>;
  /** Tracked files that `.gitattributes` marks `linguist-generated`. */
  generatedFiles?(cwd: string): Promise<readonly string[]>;
  /** Tracked files that are not as they were at `baseSha`, committed or not; null on a git error. */
  filesUnlike?(cwd: string, baseSha: string): Promise<readonly string[] | null>;
  /** Every path that git keeps track of; null on a git error. */
  trackedFiles?(cwd: string): Promise<readonly string[] | null>;
  /** How many tracked files have the same kind of name (`*.py`) as one of these. */
  countLike?(cwd: string, files: readonly string[]): Promise<number>;
  /** Drops the uncommitted changes to these files. */
  putBack?(cwd: string, files: readonly string[]): Promise<void>;
}
