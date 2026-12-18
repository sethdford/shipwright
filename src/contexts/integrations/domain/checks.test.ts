import { describe, expect, test } from "bun:test";
import {
  batchAnnotations,
  buildAnnotationsPayload,
  buildCreateCheckRunPayload,
  buildUpdateCheckRunPayload,
  isNoGithubEnv,
  parseCheckRunId,
  parseCheckRunsResponse,
  parseChecksArgs,
  parseGithubRepoUrl,
  renderCheckRunsTable,
} from "./checks";

describe("checks domain", () => {
  test("parseGithubRepoUrl parses HTTPS and SSH remotes", () => {
    expect(parseGithubRepoUrl("https://github.com/octocat/hello.git")).toEqual({
      owner: "octocat",
      repo: "hello",
    });
    expect(parseGithubRepoUrl("git@github.com:sethdford/shipwright.git")).toEqual({
      owner: "sethdford",
      repo: "shipwright",
    });
    expect(parseGithubRepoUrl("https://github.com/org/repo")).toEqual({
      owner: "org",
      repo: "repo",
    });
    expect(parseGithubRepoUrl("")).toBeNull();
  });

  test("isNoGithubEnv detects 1 and true", () => {
    expect(isNoGithubEnv({ NO_GITHUB: "1" })).toBe(true);
    expect(isNoGithubEnv({ NO_GITHUB: "true" })).toBe(true);
    expect(isNoGithubEnv({ NO_GITHUB: "" })).toBe(false);
    expect(isNoGithubEnv({})).toBe(false);
  });

  test("buildCreateCheckRunPayload and buildUpdateCheckRunPayload", () => {
    const create = buildCreateCheckRunPayload(
      "abc123",
      "shipwright/build",
      "in_progress",
      "2026-01-01T00:00:00Z",
      "https://example.com/run",
    );
    expect(create).toEqual({
      head_sha: "abc123",
      name: "shipwright/build",
      status: "in_progress",
      started_at: "2026-01-01T00:00:00Z",
      details_url: "https://example.com/run",
    });

    const update = buildUpdateCheckRunPayload(
      "completed",
      "2026-01-01T00:05:00Z",
      "success",
      "Build passed",
      "All green",
      "Details",
    );
    expect(update).toEqual({
      status: "completed",
      conclusion: "success",
      completed_at: "2026-01-01T00:05:00Z",
      output: { title: "Build passed", summary: "All green", text: "Details" },
    });
  });

  test("batchAnnotations chunks at 50 annotations per request", () => {
    const items = Array.from({ length: 75 }, (_, i) => ({
      path: `file${i + 1}.ts`,
      start_line: i + 1,
      end_line: i + 1,
      annotation_level: "warning" as const,
      message: `Issue ${i + 1}`,
    }));
    const batches = batchAnnotations(items);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(50);
    expect(batches[1]).toHaveLength(25);
    const payload = buildAnnotationsPayload(batches[0] ?? []);
    expect((payload.output as { annotations: unknown[] }).annotations).toHaveLength(50);
  });

  test("parseCheckRunId and parseCheckRunsResponse handle valid and invalid JSON", () => {
    expect(parseCheckRunId('{"id":99887,"name":"build"}')).toBe("99887");
    expect(parseCheckRunId("{}")).toBeNull();
    expect(parseCheckRunId("not-json")).toBeNull();

    const parsed = parseCheckRunsResponse(
      JSON.stringify({
        check_runs: [
          { id: 111, name: "build", status: "completed", conclusion: "success" },
          { id: 222, name: "test", status: "in_progress", conclusion: null },
        ],
      }),
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.name).toBe("build");
    expect(renderCheckRunsTable(parsed)).toContain("Check Runs (2)");
    expect(renderCheckRunsTable([])).toContain("No check runs found");
  });

  test("parseChecksArgs parses CLI subcommands", () => {
    expect(parseChecksArgs([])).toEqual({ kind: "help" });
    expect(parseChecksArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseChecksArgs(["list"])).toEqual({ kind: "list", sha: "HEAD" });
    expect(parseChecksArgs(["list", "abc123"])).toEqual({ kind: "list", sha: "abc123" });
    expect(parseChecksArgs(["create", "abc123", "shipwright/build"])).toEqual({
      kind: "create",
      sha: "abc123",
      name: "shipwright/build",
      status: "in_progress",
      detailsUrl: "",
    });
    expect(parseChecksArgs(["bogus"])).toEqual({ kind: "unknown", subcommand: "bogus" });
  });
});
