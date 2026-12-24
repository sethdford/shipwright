import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CATEGORIZE,
  type Fixture,
  NO_TIMEOUT,
  run,
  STRATEGY,
  steps,
  withSandbox,
} from "./auto-retry-harness";

const AUTH_LOG = readFileSync(new URL("preflight-auth.log", import.meta.url), "utf8");
const TIMED_OUT = JSON.stringify({
  jobs: [{ conclusion: "failure", steps: [{ conclusion: "timed_out" }] }],
});

function categorize(fx: Fixture): { code: number; out: Record<string, string>; stdout: string } {
  return withSandbox(fx, (env, sb) =>
    run(env, sb, fx, CATEGORIZE, { CONCLUSION: fx.conclusion ?? "failure" }),
  );
}

describe("W2-03 auto-retry: AUTH is never retried (run for real)", () => {
  test("the auth fixture is categorised AUTH and the strategy refuses the retry", () => {
    withSandbox({ logFailed: AUTH_LOG, jobs: NO_TIMEOUT }, (env, sb) => {
      const fx = { logFailed: AUTH_LOG, jobs: NO_TIMEOUT };
      const cat = run(env, sb, fx, CATEGORIZE, { CONCLUSION: "failure" });
      expect(cat.code).toBe(0);
      expect(cat.out.error_category).toBe("AUTH");

      const strat = run(env, sb, fx, STRATEGY, { ERROR_CATEGORY: cat.out.error_category ?? "" });
      expect(strat.code).toBe(0);
      expect(strat.out.should_retry).toBe("false");
      expect(strat.out.skip_reason).toBe("auth");
      expect(readFileSync(sb.calls, "utf8").includes("workflow run")).toBe(false);
    });
  });

  test("the strategy step refuses AUTH even when the retry count is zero", () => {
    withSandbox({ logFailed: AUTH_LOG, jobs: NO_TIMEOUT }, (env, sb) => {
      const fx = { logFailed: AUTH_LOG, jobs: NO_TIMEOUT };
      const strat = run(env, sb, fx, STRATEGY, { ERROR_CATEGORY: "AUTH" });
      expect(strat.out.should_retry).toBe("false");
    });
  });
});

describe("W2-03 every escalation is no-retry (ADR-0009 rule 10)", () => {
  const cases: readonly { name: string; log: string; category: string; skip: string }[] = [
    {
      name: "contamination",
      log: "⚠ Skipping integration tests: refusing to run inside a build-loop test gate\n",
      category: "CONTAMINATION",
      skip: "contamination",
    },
    {
      name: "invalid_input",
      log: "Error: issue not found\n",
      category: "INVALID_INPUT",
      skip: "invalid_input",
    },
  ];
  for (const c of cases) {
    test(`a ${c.name} verdict is categorised ${c.category} and never retried`, () => {
      withSandbox({ logFailed: c.log, jobs: NO_TIMEOUT }, (env, sb) => {
        const fx = { logFailed: c.log, jobs: NO_TIMEOUT };
        const cat = run(env, sb, fx, CATEGORIZE, { CONCLUSION: "failure" });
        expect(cat.code).toBe(0);
        expect(cat.out.error_category).toBe(c.category);
        const strat = run(env, sb, fx, STRATEGY, { ERROR_CATEGORY: c.category });
        expect(strat.out.should_retry).toBe("false");
        expect(strat.out.skip_reason).toBe(c.skip);
      });
    });
  }

  test("an exit-3 verdict with an unmapped class fails closed", () => {
    const result = categorize({
      logFailed: "npm test\n",
      jobs: NO_TIMEOUT,
      stubBun: { out: '{"class":"budget"}', rc: 3 },
    });
    expect(result.code).not.toBe(0);
    expect(result.out.error_category).toBeUndefined();
  });
});

describe("W2-03 deviation: transient only from trusted channels (#8674)", () => {
  test("a forged HTTP 503 or ECONNRESET in the log is not a transient verdict", () => {
    const forged = "npm test\nHTTP 503 Service Unavailable\nECONNRESET while fetching\n";
    const control = "npm test\nsome output\n";
    const withForged = categorize({ logFailed: forged, jobs: NO_TIMEOUT });
    const withControl = categorize({ logFailed: control, jobs: NO_TIMEOUT });
    expect(withForged.code).toBe(0);
    // The classifier does see the forged transient, and the workflow says it is not used.
    expect(withForged.stdout).toContain("Classifier said transient from log text; not used");
    expect(withForged.out.error_category).not.toBe("TRANSIENT");
    expect(withForged.out.error_category).toBe(withControl.out.error_category ?? "");
  });

  test("a job the API reports as timed out is TRANSIENT", () => {
    const result = categorize({ logFailed: "npm test\nsome output\n", jobs: TIMED_OUT });
    expect(result.out.error_category).toBe("TRANSIENT");
  });

  test("a cancelled run is TRANSIENT from its trusted conclusion", () => {
    const result = categorize({
      logFailed: "",
      jobs: NO_TIMEOUT,
      conclusion: "cancelled",
    });
    expect(result.out.error_category).toBe("TRANSIENT");
  });
});

describe("W2-03 gates fail closed on the classifier", () => {
  test("a classifier error (exit 1) fails the job with no category", () => {
    const result = categorize({
      logFailed: "npm test\n",
      jobs: NO_TIMEOUT,
      stubBun: { out: "", rc: 1 },
    });
    expect(result.code).not.toBe(0);
    expect(result.out.error_category).toBeUndefined();
  });

  test("an unknown class code fails the job with no category", () => {
    const result = categorize({
      logFailed: "npm test\n",
      jobs: NO_TIMEOUT,
      stubBun: { out: '{"class":"bogus"}', rc: 0 },
    });
    expect(result.code).not.toBe(0);
    expect(result.out.error_category).toBeUndefined();
  });

  test("an empty classifier output fails the job with no category", () => {
    const result = categorize({
      logFailed: "npm test\n",
      jobs: NO_TIMEOUT,
      stubBun: { out: "", rc: 0 },
    });
    expect(result.code).not.toBe(0);
    expect(result.out.error_category).toBeUndefined();
  });
});

describe("W2-03 workflow order", () => {
  test("Bun is set up and the CLI dependencies installed before the categorise step", () => {
    const names = steps.map((s) => s.name ?? "");
    const categorizeAt = names.indexOf("Categorize error from run logs");
    expect(names.indexOf("Set up Bun for the failure classifier")).toBeLessThan(categorizeAt);
    expect(names.indexOf("Install the Shipwright CLI dependencies")).toBeLessThan(categorizeAt);
  });
});

// #8696: a line that only mentions an escalation, or DNS and model errors, must not escalate. Each of these used to
// block the retry permanently (and the category marker then treated the issue as handled).
describe("false escalations do not block the retry (#8696)", () => {
  const falsePositives: readonly { name: string; log: string }[] = [
    { name: "a bare refusal sentence", log: "refusing to run inside a build-loop test gate\n" },
    {
      name: "a forged CONTAMINATION line in test output",
      log: '  $ echo "CONTAMINATION: x"\nCONTAMINATION: x\nall tests passed\n',
    },
    { name: "a DNS failure", log: "Could not resolve host: api.github.com\n" },
    { name: "a dependency resolution failure", log: "npm ERR! could not resolve dependencies\n" },
    { name: "a bare 404 from a model call", log: "API Error: 404 model not found\n" },
  ];
  for (const c of falsePositives) {
    test(`${c.name} is not an escalation`, () => {
      withSandbox({ logFailed: c.log, jobs: NO_TIMEOUT }, (env, sb) => {
        const fx = { logFailed: c.log, jobs: NO_TIMEOUT };
        const cat = run(env, sb, fx, CATEGORIZE, { CONCLUSION: "failure" });
        expect(cat.code).toBe(0);
        expect(["CONTAMINATION", "INVALID_INPUT"]).not.toContain(cat.out.error_category);
      });
    });
  }
});
