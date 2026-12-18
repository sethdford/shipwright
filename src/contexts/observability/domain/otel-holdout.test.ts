import { describe, expect, test } from "bun:test";
import { compileOtelToHoldouts, normalizeOtelPayload, otelErrorFingerprint } from "./otel-holdout";
import { renderCompiledTests, renderOtelCompileReport } from "./otel-holdout-render";

describe("otel-holdout compiler", () => {
  test("deduplicates similar error spans across UUIDs and compiles holdouts + rollback verdict", () => {
    const spans = normalizeOtelPayload([
      {
        traceId: "t1",
        service: "billing-api",
        operation: "POST /charge",
        httpRoute: "/charge",
        status: "error",
        statusCode: 500,
        errorMessage: "Timeout charging customer 123e4567-e89b-12d3-a456-426614174000 after 5000ms",
      },
      {
        traceId: "t2",
        service: "billing-api",
        operation: "POST /charge",
        httpRoute: "/charge",
        status: "error",
        statusCode: 500,
        errorMessage: "Timeout charging customer 999e4567-e89b-12d3-a456-426614174999 after 5120ms",
      },
      {
        traceId: "t3",
        service: "billing-api",
        operation: "GET /health",
        status: "ok",
        statusCode: 200,
      },
    ]);

    const [first, second] = spans;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(otelErrorFingerprint(first)).toBe(otelErrorFingerprint(second));
    }
    const report = compileOtelToHoldouts(spans, { sloErrorRatePct: 10 });
    expect(report.totalSpans).toBe(3);
    expect(report.errorSpans).toBe(2);
    expect(report.uniqueIncidents).toBe(1);
    expect(report.rollback.trigger).toBe(true);
    expect(report.rollback.action).toBe("trip_breaker_and_rollback");
    expect(report.holdoutCase.split).toBe("holdout");
    expect(report.holdoutCase.scenarios).toHaveLength(1);
    expect(renderCompiledTests(report)).toContain(
      'import { describe, expect, test } from "bun:test";',
    );
    expect(renderOtelCompileReport(report)).toContain("trip_breaker_and_rollback");
  });

  test("parses standard OTLP resourceSpans payload format", () => {
    const otlp = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "abc",
                  name: "POST /orders",
                  status: { code: 2, message: "db connection refused" },
                  attributes: [{ key: "http.route", value: { stringValue: "/orders" } }],
                },
              ],
            },
          ],
        },
      ],
    };
    const spans = normalizeOtelPayload(otlp);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.service).toBe("checkout");
    expect(spans[0]?.status).toBe("error");
    expect(spans[0]?.httpRoute).toBe("/orders");
  });
});
