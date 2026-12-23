/**
 * The merge record (ADR-0056) for the record page. website.yml puts the file here from the
 * shipwright-data branch before it builds; without it (a local or PR build) the page says so.
 */
import type { MergeRecord } from "../../tools/record/types";

const files = import.meta.glob<{ default: MergeRecord }>("./data/merge-record.json", {
  eager: true,
});

export const mergeRecord: MergeRecord | null = Object.values(files)[0]?.default ?? null;
