import { describe, expect, test } from "bun:test";
import {
  extractDocumentedSwitches,
  extractPublicSwitches,
  findUndocumentedSwitches,
} from "./check-switches";

describe("check-switches (#8823)", () => {
  test("extracts public switches and skips internal helper vars", () => {
    const src = `
      _DIR="\${SW_ENV_CACHE_DIR:-/tmp}"
      mode="\${SHIPWRIGHT_PROOF:-advisory}"
      sandbox="\${SW_TEST_SANDBOX:-on}"
      max="\${HANDOFF_MAX_FILES:-60}"
      def="\${HANDOFF_PROTECTED_DEFAULT:-x}"
    `;
    expect(extractPublicSwitches(src)).toEqual([
      "HANDOFF_MAX_FILES",
      "SHIPWRIGHT_PROOF",
      "SW_TEST_SANDBOX",
    ]);
  });

  test("parses backticked switch names from markdown", () => {
    const md = "| `SHIPWRIGHT_PROOF`, `SW_ENV_CACHE` | `on` | effect |";
    const set = extractDocumentedSwitches(md);
    expect(set.has("SHIPWRIGHT_PROOF")).toBe(true);
    expect(set.has("SW_ENV_CACHE")).toBe(true);
  });

  test("all public switches in canonical pipeline modules are documented in switches.md", () => {
    expect(findUndocumentedSwitches()).toEqual([]);
  });
});
