import type {
  AcceptanceGateResult,
  AcceptancePrepared,
  AcceptancePrepareRequest,
  AcceptanceRequest,
  PipelineAcceptancePort,
} from "../contexts/delivery";
import type { AdapterError } from "../shared/kernel/ports";
import { ok, type Result } from "../shared/kernel/result";

const PREPARED: AcceptancePrepared = {
  status: "not_testable",
  detail: "",
  brief: "",
  tests: [],
  log: "",
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
};

/** Acceptance tests with canned outcomes; by default nothing is testable and nothing is locked. */
export function fakeAcceptance(
  opts: {
    readonly prepared?: Partial<AcceptancePrepared> | AdapterError;
    readonly gates?: readonly (Partial<AcceptanceGateResult> | AdapterError)[];
  } = {},
): PipelineAcceptancePort & {
  readonly prepares: AcceptancePrepareRequest[];
  readonly gateCalls: AcceptanceRequest[];
} {
  const prepares: AcceptancePrepareRequest[] = [];
  const gateCalls: AcceptanceRequest[] = [];
  const reply = <T>(base: T, given: Partial<T> | AdapterError = {}): Result<T, AdapterError> =>
    "kind" in given
      ? { ok: false, error: given as AdapterError }
      : ok({ ...base, ...(given as Partial<T>) });
  return {
    prepares,
    gateCalls,
    prepare: async (req) => {
      prepares.push(req);
      return reply(PREPARED, opts.prepared);
    },
    gate: async (req) => {
      gateCalls.push(req);
      const base: AcceptanceGateResult = { status: "none", detail: "", log: "" };
      return reply(base, opts.gates?.[Math.min(gateCalls.length, opts.gates.length) - 1]);
    },
  };
}
