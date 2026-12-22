import { describe, expect, test } from "bun:test";
import {
  formatDeploymentTable,
  isValidDeployState,
  parseDeploymentList,
  rollbackCandidates,
} from "./deploy";

describe("integrations deploy domain", () => {
  test("parses deployment list and selects rollback target", () => {
    const list = parseDeploymentList(
      '[{"id":300,"ref":"v3.0","environment":"production"},{"id":299,"ref":"v2.9","environment":"production"}]',
    );
    const rb = rollbackCandidates(list ?? [], "production");
    expect(rb.current?.id).toBe(300);
    expect(rb.older.map((d) => d.ref)).toEqual(["v2.9"]);
    expect(formatDeploymentTable(list ?? [])).toContain("v3.0");
    expect(rollbackCandidates([], "production")).toEqual({ older: [] });
    expect(parseDeploymentList("<html>")).toBeNull();
  });

  test("validates deployment states", () => {
    expect(isValidDeployState("success")).toBe(true);
    expect(isValidDeployState("bogus")).toBe(false);
  });
});
