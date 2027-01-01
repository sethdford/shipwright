/** What became of earlier merges, as a file that this computer may have (ADR-0108). */
export interface MergeRecordPort {
  /** Without a record a person merges. Otherwise the rule is only asked where there is one. */
  readonly required: boolean;
  /** Null when there is no file. */
  read(): Promise<string | null>;
}
