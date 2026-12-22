/** The options of `shipwright vitals`. Pure (F1). */
import { lookUp } from "../../../shared/kernel/flags";

export type VitalsOutputMode = "dashboard" | "json" | "score" | "verdict" | "budget";

export interface VitalsRequest {
  readonly issueNum: string;
  readonly stateFile: string | null;
  readonly artifactsDir: string | null;
  readonly mode: VitalsOutputMode;
}

export type ParseVitalsResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "run"; readonly request: VitalsRequest }
  | { readonly ok: false; readonly error: string };

const VITALS_MODES: Readonly<Record<string, VitalsOutputMode>> = {
  "--json": "json",
  "--score": "score",
  "--verdict": "verdict",
  "--budget": "budget",
};
const VITALS_OPTIONS: Readonly<Record<string, "issueNum" | "stateFile" | "artifactsDir">> = {
  "--issue": "issueNum",
  "-i": "issueNum",
  "--state": "stateFile",
  "--artifacts": "artifactsDir",
};

export function parseVitalsArgs(args: readonly string[]): ParseVitalsResult {
  const given: Partial<Record<"issueNum" | "stateFile" | "artifactsDir", string>> = {};
  let mode: VitalsOutputMode = "dashboard";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h" || arg === "help") return { ok: true, kind: "help" };
    const option = lookUp(VITALS_OPTIONS, arg);
    if (option) {
      const val = args[i + 1] ?? null;
      const what = option === "issueNum" ? "value" : "path";
      if (val === null) return { ok: false, error: `${arg} requires a ${what}` };
      given[option] = val;
      i++;
      continue;
    }
    const wanted = lookUp(VITALS_MODES, arg);
    if (!wanted) return { ok: false, error: `Unknown option: ${arg}` };
    mode = wanted;
  }
  const { issueNum = "", stateFile = null, artifactsDir = null } = given;
  return { ok: true, kind: "run", request: { issueNum, stateFile, artifactsDir, mode } };
}
