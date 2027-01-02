import { join } from "node:path";
import type { MergeRecordPort } from "../../contexts/delivery";
import { resolvePaths } from "../paths";

/** `SHIPWRIGHT_MERGE_RIGHT`: `auto`, `required` or `off`. An unknown value is taken as the strictest. */
export function mergeRecordOf(
  env: Readonly<Record<string, string | undefined>>,
): MergeRecordPort | undefined {
  const mode = env.SHIPWRIGHT_MERGE_RIGHT?.trim() || "auto";
  if (mode === "off") return undefined;
  const file = Bun.file(join(resolvePaths(env).stateDir, "record", "merge-record.json"));
  return {
    required: mode !== "auto",
    read: async () => ((await file.exists()) ? file.text() : null),
  };
}
