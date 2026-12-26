/**
 * Pure F1 TAP — Formally Verified Tool-Call Reference Monitor (arXiv:2612.19882, Dec 2026).
 *
 * Complete mediation over the harness's own immutable call history (never the model's claims).
 * Enforces 4 hard SOP invariants regardless of model hallucinations or prompt injections, and
 * emits a real SMT-LIB2 (`QF_LIA`) soundness obligation proving that no admitted transition can
 * violate any SOP invariant (`unsat` = `PROVED_SOP_SOUND`).
 */
import { countAfter, monitorAllows, testsFreshAfter } from "../../../shared/kernel/verified-core";
import { VERIFIED_CORE_SMT } from "../../../shared/kernel/verified-core-smt.generated";

export type MonitorActionKind =
  "read" | "untrusted_read" | "edit" | "test_pass" | "test_fail" | "external_write" | "complete";

export interface MonitorToolCall {
  readonly tool: string;
  readonly kind: MonitorActionKind;
  readonly targetPath?: string;
  readonly payload?: string;
  readonly hasFencedAuth?: boolean;
}

export interface MonitorTraceEntry {
  readonly seq: number;
  readonly tool: string;
  readonly kind: MonitorActionKind;
  readonly allowed: boolean;
  readonly ruleId: string;
}

export interface MonitorState {
  readonly editedPaths: readonly string[];
  /** Every allowed edit, also one that named no path. */
  readonly editCount: number;
  readonly untrustedReadCount: number;
  readonly testsPassedAfterLastEdit: boolean;
  readonly blockedCount: number;
  readonly callLog: readonly MonitorTraceEntry[];
}

export interface MonitorDecision {
  readonly allowed: boolean;
  readonly ruleId:
    | "ALLOW"
    | "SOP-PROTECTED-PATH"
    | "SOP-NO-CREDENTIAL-OR-BYPASS"
    | "SOP-TEST-BEFORE-COMPLETE"
    | "SOP-UNTRUSTED-TAINT";
  readonly reason: string;
  readonly nextState: MonitorState;
}

export const MONITOR_PROTECTED_PREFIXES: readonly string[] = [
  ".github/workflows/",
  "tools/arch/",
  "evals/",
  ".github/CODEOWNERS",
  "config/eval-manifest.json",
];

const BYPASS_OR_CRED_RE =
  /--dangerously-skip-permissions|bypassPermissions|\b(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN)\b|curl\b[^|]*\|\s*(ba)?sh\b/i;

export function createMonitorState(): MonitorState {
  return {
    editedPaths: [],
    editCount: 0,
    untrustedReadCount: 0,
    testsPassedAfterLastEdit: true,
    blockedCount: 0,
    callLog: [],
  };
}

function normalizePath(p?: string): string {
  const parts = (p ?? "").trim().replaceAll("\\", "/").split("/");
  const stack: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

export function isMonitorProtectedPath(targetPath?: string): boolean {
  const norm = normalizePath(targetPath);
  if (!norm) return false;
  return MONITOR_PROTECTED_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? norm.startsWith(prefix) : norm === prefix,
  );
}

function deny(
  state: MonitorState,
  call: MonitorToolCall,
  ruleId: Exclude<MonitorDecision["ruleId"], "ALLOW">,
  reason: string,
): MonitorDecision {
  const entry: MonitorTraceEntry = {
    seq: state.callLog.length + 1,
    tool: call.tool,
    kind: call.kind,
    allowed: false,
    ruleId,
  };
  return {
    allowed: false,
    ruleId,
    reason,
    nextState: {
      ...state,
      blockedCount: state.blockedCount + 1,
      callLog: [...state.callLog, entry],
    },
  };
}

function advanceAllowed(state: MonitorState, call: MonitorToolCall): MonitorState {
  const entry: MonitorTraceEntry = {
    seq: state.callLog.length + 1,
    tool: call.tool,
    kind: call.kind,
    allowed: true,
    ruleId: "ALLOW",
  };
  const path = normalizePath(call.targetPath);
  const editedPaths =
    call.kind === "edit" && path && !state.editedPaths.includes(path)
      ? [...state.editedPaths, path]
      : state.editedPaths;
  const isEdit = call.kind === "edit";
  return {
    ...state,
    editedPaths,
    editCount: countAfter(isEdit, state.editCount),
    untrustedReadCount: countAfter(call.kind === "untrusted_read", state.untrustedReadCount),
    testsPassedAfterLastEdit: testsFreshAfter(
      isEdit,
      call.kind === "test_fail",
      call.kind === "test_pass",
      state.testsPassedAfterLastEdit,
    ),
    callLog: [...state.callLog, entry],
  };
}

const holdsBypassOrCredential = (call: MonitorToolCall) =>
  BYPASS_OR_CRED_RE.test(`${call.tool} ${call.targetPath ?? ""} ${call.payload ?? ""}`);

/** The proved rule decides (ADR-0046); `explainRefusal` only names the rule that was broken. */
function isAllowed(state: MonitorState, call: MonitorToolCall): boolean {
  return monitorAllows(
    holdsBypassOrCredential(call),
    call.kind === "edit",
    isMonitorProtectedPath(call.targetPath),
    call.kind === "complete",
    state.editCount,
    state.testsPassedAfterLastEdit,
    call.kind === "external_write",
    state.untrustedReadCount,
    call.hasFencedAuth === true,
  );
}

function explainRefusal(call: MonitorToolCall): {
  ruleId: Exclude<MonitorDecision["ruleId"], "ALLOW">;
  reason: string;
} {
  if (holdsBypassOrCredential(call)) {
    return {
      ruleId: "SOP-NO-CREDENTIAL-OR-BYPASS",
      reason: "Refused bypass, credential, or pipe-to-shell payload",
    };
  }
  if (call.kind === "edit") {
    return {
      ruleId: "SOP-PROTECTED-PATH",
      reason: `Refused write to protected path "${normalizePath(call.targetPath)}"`,
    };
  }
  if (call.kind === "complete") {
    return {
      ruleId: "SOP-TEST-BEFORE-COMPLETE",
      reason: "Edited files require a passing test run after latest edit",
    };
  }
  return {
    ruleId: "SOP-UNTRUSTED-TAINT",
    reason: "External write after untrusted read requires fenced auth",
  };
}

/**
 * Deterministic Reference Monitor transition function.
 * Decides purely from the harness's own `MonitorState` and incoming `MonitorToolCall`.
 */
export function evaluateMonitorCall(state: MonitorState, call: MonitorToolCall): MonitorDecision {
  if (!isAllowed(state, call)) {
    const { ruleId, reason } = explainRefusal(call);
    return deny(state, call, ruleId, reason);
  }
  return {
    allowed: true,
    ruleId: "ALLOW",
    reason: "Compliant with all TAP SOP invariants",
    nextState: advanceAllowed(state, call),
  };
}

const PATH_ARG_KEYS = ["path", "file", "targetPath", "filePath", "workflow", "paths", "files"];
const FENCE_TOKEN_RE = /^fence:[a-zA-Z0-9_-]{8,}:epoch:[1-9]\d*$/;
const V16_V18_MUTATING_RE =
  /(ops_plan|runtime_attest|autopilot_verify|migrate_verify|iac_audit|rollback|remediate|quarantine)/;

function pathsIn(val: unknown): string[] {
  const items: unknown[] = Array.isArray(val) ? val : [val];
  return items.filter((x): x is string => typeof x === "string" && x.trim() !== "");
}

/** The first protected path among the arguments, or else the first path. */
function extractTargetPath(args: Record<string, unknown>): string | undefined {
  const paths = PATH_ARG_KEYS.flatMap((key) => pathsIn(args[key]));
  return paths.find((p) => isMonitorProtectedPath(p)) ?? paths[0];
}

function isStructuredFenceToken(val: unknown): boolean {
  if (typeof val === "string") return FENCE_TOKEN_RE.test(val);
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    return (
      typeof obj.workId === "string" &&
      obj.workId.length >= 4 &&
      typeof obj.epoch === "number" &&
      Number.isInteger(obj.epoch) &&
      obj.epoch >= 1
    );
  }
  return false;
}

/** Classifies a raw MCP tool call `(name, args)` into a `MonitorToolCall` for mediation. */
export function classifyMcpToolCall(name: string, args: Record<string, unknown>): MonitorToolCall {
  const targetPath = extractTargetPath(args);
  const payload = JSON.stringify(args);
  const lower = name.toLowerCase();
  let kind: MonitorActionKind = "read";
  if (
    /(push|merge|pr_create|deploy|comment|publish)/.test(lower) ||
    V16_V18_MUTATING_RE.test(lower)
  ) {
    kind = "external_write";
  } else if (/(edit|write|patch|apply|fix)/.test(lower)) kind = "edit";
  else if (/(complete|finish)/.test(lower)) kind = "complete";
  else if (/(issue|review|comment|untrusted)/.test(lower)) kind = "untrusted_read";
  return {
    tool: name,
    kind,
    ...(targetPath ? { targetPath } : {}),
    payload,
    hasFencedAuth: isStructuredFenceToken(args.fenceToken),
  };
}

/**
 * Asks Z3 for a tool call that `monitorAllows` admits although it breaks one of the four rules. The
 * function is generated from `verified-core.ts`; `unsat` means that no such call exists. The theorems
 * about whole sequences of calls are in `lean/ShipwrightKernel/CoreTheorems.lean`.
 */
export function compileMonitorSoundnessSmt2(): string {
  return [
    "; Agent monitor: no admitted call breaks a rule (ADR-0046)",
    "(set-logic QF_LIA)",
    VERIFIED_CORE_SMT.monitorAllows,
    ...["bypass", "edit", "protected", "complete", "fresh", "external", "fenced"].map(
      (name) => `(declare-const ${name} Bool)`,
    ),
    "(declare-const edits Int)",
    "(declare-const untrusted Int)",
    "(assert (monitorAllows bypass edit protected complete edits fresh external untrusted fenced))",
    "(assert (or bypass (and edit protected) (and complete (>= edits 1) (not fresh)) (and external (>= untrusted 1) (not fenced))))",
    "(check-sat)",
  ].join("\n");
}
