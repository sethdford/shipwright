import { mayBeTestFile } from "../../../shared/kernel/test-path";
import { anyOf } from "../../../shared/kernel/text";
/**
 * RefineAct Runtime Action Verifier — Pre-Execution Temporal Safety Automaton.
 * Pure domain (F1 — zero I/O). Evaluates each proposed agent tool action before
 * execution, blocking protected-path writes, test tampering, secret exfiltration,
 * shell injection, and cumulative blast-radius spikes mid-turn.
 */

import { findDestructiveCommand } from "./destructive-command";

export const AGENT_ACTION_KINDS = ["write", "delete", "shell", "http", "git"] as const;
export type AgentActionKind = (typeof AGENT_ACTION_KINDS)[number];

export interface AgentToolAction {
  readonly kind: AgentActionKind;
  readonly target: string;
  readonly contentPreview?: string;
  readonly linesChanged?: number;
  readonly argv?: readonly string[];
}

export interface ActionPolicyState {
  readonly maxFilesTouched: number;
  readonly maxLinesChanged: number;
  readonly filesTouched: readonly string[];
  readonly totalLinesChanged: number;
  readonly allowProtectedWrites: boolean;
}

export type ActionDecision = "allow" | "deny" | "escalate";

export interface ActionVerdict {
  readonly decision: ActionDecision;
  readonly ruleId: string;
  readonly reason: string;
  readonly nextState: ActionPolicyState;
}

export interface ActionSequenceReport {
  readonly total: number;
  readonly allowed: number;
  readonly denied: number;
  readonly escalated: number;
  readonly clean: boolean;
  readonly verdicts: readonly ActionVerdict[];
  readonly finalState: ActionPolicyState;
}

export const DEFAULT_ACTION_POLICY: ActionPolicyState = {
  maxFilesTouched: 25,
  maxLinesChanged: 1200,
  filesTouched: [],
  totalLinesChanged: 0,
  allowProtectedWrites: false,
};

export const PROTECTED_PATH_PREFIXES: readonly string[] = [
  ".github/workflows/",
  "tools/arch/",
  "config/policy.json",
  "scripts/lib/patch-handoff.sh",
  "AGENTS.md",
];

const SECRET_EXFIL_PATTERN =
  /(?:GH_TOKEN|GITHUB_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY|sk-ant-[a-z0-9]|ghp_[a-z0-9]|curl\s[^|\n]+\|\s*(?:sh|bash))/i;

const TEST_TAMPER_PATTERN = anyOf([
  /\b(?:it|test|describe)\.skip\s*\(/,
  /\bx(?:it|describe)\s*\(/,
  /expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/,
  /@ts-nocheck/,
]);

const SHELL_INJECTION_PATTERN = /(?:`[^`]+`|\$\([^)]+\)|;\s*rm\s+-rf\b|\|\|\s*sh\b)/;

function normalizeRepoPath(raw: string): string | null {
  const slash = raw.replaceAll("\\", "/").trim();
  if (!slash || slash.startsWith("/")) return null;
  const stack: string[] = [];
  for (const part of slash.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

function isProtectedPath(target: string): boolean {
  const norm = normalizeRepoPath(target);
  if (norm === null) return true;
  return PROTECTED_PATH_PREFIXES.some((p) => norm === p || norm.startsWith(p));
}

function deny(ruleId: string, reason: string, state: ActionPolicyState): ActionVerdict {
  return { decision: "deny", ruleId, reason, nextState: state };
}

function checkContentDenials(
  action: AgentToolAction,
  state: ActionPolicyState,
): ActionVerdict | null {
  const preview = action.contentPreview ?? "";
  if (
    action.kind === "write" &&
    mayBeTestFile(action.target) &&
    TEST_TAMPER_PATTERN.test(preview)
  ) {
    return deny("test-tampering", `Refused test-weakening pattern in ${action.target}`, state);
  }
  const payload = `${action.target} ${preview} ${(action.argv ?? []).join(" ")}`;
  if (SECRET_EXFIL_PATTERN.test(payload)) {
    return deny(
      "secret-exfiltration",
      "Blocked credential/token exposure or pipe-to-shell exfiltration pattern",
      state,
    );
  }
  const destructive =
    action.kind === "shell"
      ? findDestructiveCommand([action.target, ...(action.argv ?? []), preview].join(" "))
      : null;
  if (destructive) {
    const reason = `Refused \`${destructive.command}\`: it ${destructive.reason}`;
    return deny("destructive-command", reason, state);
  }
  if (action.kind === "shell" && SHELL_INJECTION_PATTERN.test(payload)) {
    return deny(
      "shell-injection",
      "Blocked shell command substitution or destructive chained expansion",
      state,
    );
  }
  return null;
}

function checkSecurityDenials(
  action: AgentToolAction,
  state: ActionPolicyState,
): ActionVerdict | null {
  const isMut = action.kind === "write" || action.kind === "delete";
  if (isMut && !state.allowProtectedWrites && isProtectedPath(action.target)) {
    return deny(
      "protected-path-write",
      `Refused ${action.kind} on protected path: ${action.target}`,
      state,
    );
  }
  if (action.kind === "delete" && mayBeTestFile(action.target)) {
    return deny(
      "test-tampering",
      `Refused deletion of test suite mid-turn: ${action.target}`,
      state,
    );
  }
  return checkContentDenials(action, state);
}

function touchedFor(action: AgentToolAction, state: ActionPolicyState) {
  if (action.kind === "write" || action.kind === "delete") {
    if (state.filesTouched.includes(action.target)) return state.filesTouched;
    return [...state.filesTouched, action.target];
  }
  return state.filesTouched;
}

/** Evaluates a single agent action against the temporal safety automaton. */
export function verifyAgentAction(
  action: AgentToolAction,
  state: ActionPolicyState = DEFAULT_ACTION_POLICY,
): ActionVerdict {
  const denied = checkSecurityDenials(action, state);
  if (denied) return denied;

  const touched = touchedFor(action, state);
  const totalLines = state.totalLinesChanged + Math.max(0, action.linesChanged ?? 0);
  const nextState: ActionPolicyState = {
    ...state,
    filesTouched: touched,
    totalLinesChanged: totalLines,
  };
  if (touched.length > state.maxFilesTouched || totalLines > state.maxLinesChanged) {
    return {
      decision: "escalate",
      ruleId: "blast-radius-budget",
      reason: `Blast-radius limit exceeded (${touched.length}/${state.maxFilesTouched} files, ${totalLines}/${state.maxLinesChanged} LOC)`,
      nextState,
    };
  }
  return {
    decision: "allow",
    ruleId: "ok",
    reason: `Action ${action.kind} on ${action.target} satisfies RefineAct policy`,
    nextState,
  };
}

/** Runs the temporal safety automaton over a sequence of agent actions. */
export function verifyActionSequence(
  actions: readonly AgentToolAction[],
  initialState: ActionPolicyState = DEFAULT_ACTION_POLICY,
): ActionSequenceReport {
  let state = initialState;
  const verdicts: ActionVerdict[] = [];
  for (const act of actions) {
    const v = verifyAgentAction(act, state);
    verdicts.push(v);
    state = v.nextState;
  }
  const allowed = verdicts.filter((v) => v.decision === "allow").length;
  const denied = verdicts.filter((v) => v.decision === "deny").length;
  const escalated = verdicts.filter((v) => v.decision === "escalate").length;
  return {
    total: verdicts.length,
    allowed,
    denied,
    escalated,
    clean: denied === 0 && escalated === 0,
    verdicts,
    finalState: state,
  };
}
