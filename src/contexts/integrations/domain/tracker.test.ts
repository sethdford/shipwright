import { describe, expect, test } from "bun:test";
import {
  extractExternalIssueRef,
  getStageDescription,
  isTrackerAvailable,
  parseTrackerConfig,
  STAGE_DESCRIPTIONS,
} from "./tracker";

describe("integrations tracker domain", () => {
  test("parses linear/jira configs and migrates legacy linear config", () => {
    const linear = parseTrackerConfig(
      '{"provider":"linear","linear":{"api_key":"","team_id":""}}',
      '{"api_key":"lin_legacy","team_id":"tid"}',
    );
    expect(isTrackerAvailable(linear)).toBe(true);
    expect(linear.linear?.api_key).toBe("lin_legacy");

    const jira = parseTrackerConfig(
      '{"provider":"jira","jira":{"base_url":"https://x.atlassian.net","email":"a@b.c","api_token":"t","project_key":"P"}}',
    );
    expect(isTrackerAvailable(jira)).toBe(true);
    expect(isTrackerAvailable(parseTrackerConfig('{"provider":"none"}'))).toBe(false);
  });

  test("covers all 12 pipeline stage descriptions and extracts issue refs", () => {
    expect(Object.keys(STAGE_DESCRIPTIONS)).toHaveLength(12);
    expect(getStageDescription("build")).toContain("production code");
    const refs = extractExternalIssueRef("**Linear ID:** uuid-42\n**Jira:** PROJ-7");
    expect(refs.linearId).toBe("uuid-42");
    expect(refs.jiraKey).toBe("PROJ-7");
  });
});
