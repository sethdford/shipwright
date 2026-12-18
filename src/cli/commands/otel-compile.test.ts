import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeFileReader } from "../../adapters/state/node-file-reader";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { otelCompileCommand } from "./otel-compile";

describe("shipwright otel-compile CLI E2E", () => {
  test("compiles OTel spans into HoldoutCase JSON, emits tests, and trips fail-on-rollback", async () => {
    const env = await createTestEnv();
    try {
      const tracePath = join(env.home, "spans.json");
      writeFileSync(
        tracePath,
        JSON.stringify([
          {
            traceId: "tr-1",
            service: "payments",
            operation: "POST /refund",
            httpRoute: "/refund",
            status: "error",
            statusCode: 503,
            errorMessage: "upstream gateway unavailable",
          },
          {
            traceId: "tr-2",
            service: "payments",
            operation: "GET /health",
            status: "ok",
            statusCode: 200,
          },
        ]),
        "utf8",
      );

      const io1 = captureIO();
      const code1 = await otelCompileCommand.run(
        ["--input", tracePath, "--slo-error-pct", "10", "--fail-on-rollback", "--json"],
        commandContext(io1, undefined, { HOME: env.home }, new NodeFileReader()),
      );
      expect(code1).toBe(1);
      const report = JSON.parse(io1.outLines.join("")) as {
        uniqueIncidents: number;
        rollback: { trigger: boolean };
        holdoutCase: { split: string };
      };
      expect(report.uniqueIncidents).toBe(1);
      expect(report.rollback.trigger).toBe(true);
      expect(report.holdoutCase.split).toBe("holdout");

      const io2 = captureIO();
      const code2 = await otelCompileCommand.run(
        ["--input", tracePath, "--emit-tests"],
        commandContext(io2, undefined, { HOME: env.home }, new NodeFileReader()),
      );
      expect(code2).toBe(0);
      expect(io2.outLines.join("")).toContain("OTel regression");
    } finally {
      env.cleanup();
    }
  });
});
