/**
 * Pillar 4a (v12.0, ADR-0037): Algebraic Effect-Typed Capability Kernel & Deterministic Time-Travel Replay.
 *
 * Pure kernel (zero I/O): every use case declares its exact required capabilities in its TypeScript
 * type (`EffectProgram<ReqCaps, A>`), making F1 (pure domain), F5 (no hidden I/O), F9 (no privilege
 * leak), and F10 (fenced GitHub writes) statically verifiable at compile time.
 *
 * Every yielded effect is recorded into an immutable `EffectTraceEvent[]`, enabling 100% offline
 * deterministic time-travel replay (`replayEffectTrace`) with zero LLM or network calls.
 */

export type CapabilityKind =
  "read_repo" | "solve_z3" | "fenced_gh_write" | "budget_debit" | "agent_turn" | "emit_metric";

export interface EffectRequestMap {
  readonly read_repo: { readonly path: string };
  readonly solve_z3: { readonly smt2: string };
  readonly fenced_gh_write: {
    readonly fenceEpoch: number;
    readonly idempotencyKey: string;
    readonly action: string;
  };
  readonly budget_debit: { readonly usd: number; readonly stage: string };
  readonly agent_turn: { readonly promptDigest: string; readonly model: string };
  readonly emit_metric: { readonly name: string; readonly value: number };
}

export interface EffectResponseMap {
  readonly read_repo: string | null;
  readonly solve_z3: "sat" | "unsat" | "unknown";
  readonly fenced_gh_write: { readonly applied: boolean; readonly ref?: string };
  readonly budget_debit: { readonly allowed: boolean; readonly remainingUsd: number };
  readonly agent_turn: { readonly output: string; readonly tokens: number };
  readonly emit_metric: undefined;
}

export type CapabilityEffect<K extends CapabilityKind = CapabilityKind> = {
  readonly kind: K;
  readonly payload: EffectRequestMap[K];
};

export type EffectHandlers<Req extends CapabilityKind> = {
  readonly [K in Req]: (
    payload: EffectRequestMap[K],
  ) => EffectResponseMap[K] | Promise<EffectResponseMap[K]>;
};

export type EffectProgram<Req extends CapabilityKind, A> = () => Generator<
  CapabilityEffect<Req>,
  A,
  unknown
>;

export interface EffectTraceEvent {
  readonly seq: number;
  readonly kind: CapabilityKind;
  readonly payload: unknown;
  readonly response: unknown;
}

export interface EffectRunResult<A> {
  readonly value: A;
  readonly trace: readonly EffectTraceEvent[];
}

export interface EffectReplayResult<A> {
  readonly schema: "effect-replay-1";
  readonly deterministic: boolean;
  readonly stepsReplayed: number;
  readonly value?: A;
  readonly divergence?: string;
}

/** Helper constructing a typed capability effect step. */
export function perform<K extends CapabilityKind>(
  kind: K,
  payload: EffectRequestMap[K],
): CapabilityEffect<K> {
  return { kind, payload };
}

/**
 * Executes an `EffectProgram<Req, A>` against typed capability handlers, enforcing declared
 * capabilities and recording every effect/response pair into an immutable trace log.
 */
export async function runEffectProgram<Req extends CapabilityKind, A>(
  program: EffectProgram<Req, A>,
  handlers: EffectHandlers<Req>,
): Promise<EffectRunResult<A>> {
  const gen = program();
  const trace: EffectTraceEvent[] = [];
  let next = gen.next();
  let seq = 0;

  while (!next.done) {
    const eff = next.value;
    const handler = handlers[eff.kind] as (p: unknown) => unknown | Promise<unknown>;
    if (!handler) {
      throw new Error(`Capability denied at runtime: undeclared effect '${eff.kind}'`);
    }
    const response = await handler(eff.payload);
    trace.push({ seq: seq++, kind: eff.kind, payload: eff.payload, response });
    next = gen.next(response);
  }

  return { value: next.value, trace };
}

function checkReplayStep(
  eff: CapabilityEffect,
  recorded: EffectTraceEvent | undefined,
  idx: number,
  total: number,
): string | null {
  if (!recorded) {
    return `Step ${idx}: program yielded '${eff.kind}' beyond recorded trace length (${total}).`;
  }
  if (
    eff.kind !== recorded.kind ||
    JSON.stringify(eff.payload) !== JSON.stringify(recorded.payload)
  ) {
    return `Step ${idx}: expected ${recorded.kind}(${JSON.stringify(recorded.payload)}), got ${eff.kind}(${JSON.stringify(eff.payload)}).`;
  }
  return null;
}

/**
 * Deterministically replays an `EffectProgram` 100% offline from a previously recorded trace
 * (zero I/O, zero LLM calls). Flags exact step divergence if the program requests a different
 * effect kind or payload than recorded.
 */
export function replayEffectTrace<Req extends CapabilityKind, A>(
  program: EffectProgram<Req, A>,
  recordedTrace: readonly EffectTraceEvent[],
): EffectReplayResult<A> {
  const gen = program();
  let next = gen.next();
  let idx = 0;

  while (!next.done) {
    const recorded = recordedTrace[idx];
    const divergence = checkReplayStep(next.value, recorded, idx, recordedTrace.length);
    if (divergence) {
      return { schema: "effect-replay-1", deterministic: false, stepsReplayed: idx, divergence };
    }
    idx += 1;
    next = gen.next(recorded?.response);
  }
  return { schema: "effect-replay-1", deterministic: true, stepsReplayed: idx, value: next.value };
}
