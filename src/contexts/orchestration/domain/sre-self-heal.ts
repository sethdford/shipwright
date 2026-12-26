/**
 * Moonshot 9 (ADR-0073): Closed-Loop Self-Healing Production SRE.
 *
 * Fail-closed multi-window SLO burn detector (NaN -> fast-burn-critical), counterfactual
 * commit bisect requiring score > 0 before targeting a suspect, and strict ADR-0047
 * human-approval gating (NaN or negative blastRadiusPct always requires human approval).
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface SloBurnWindow {
  readonly service: string;
  readonly shortWindowBurnRate: number;
  readonly longWindowBurnRate: number;
  readonly errorBudgetRemainingPct: number;
  readonly failingRoute: string;
  readonly detectedAtIso: string;
}

export interface CandidateCommit {
  readonly sha: string;
  readonly author: string;
  readonly deployedAtIso: string;
  readonly touchedServices: readonly string[];
  readonly touchedFiles: readonly string[];
}

export interface SuspectRanking {
  readonly sha: string;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface SelfHealPlan {
  readonly schema: "sre-self-heal-plan-v1";
  readonly triggered: boolean;
  readonly severity: "none" | "slow-burn" | "fast-burn-critical";
  readonly topSuspect: SuspectRanking | null;
  readonly rankedSuspects: readonly SuspectRanking[];
  readonly canaryStepsPct: readonly number[];
  readonly requiresHumanApproval: boolean;
  readonly action: "noop" | "open-verified-hotfix-pr" | "fenced-canary-rollback";
  readonly planDigest: string;
}

export function classifySloBurn(w: SloBurnWindow): "none" | "slow-burn" | "fast-burn-critical" {
  if (
    !Number.isFinite(w.shortWindowBurnRate) ||
    !Number.isFinite(w.longWindowBurnRate) ||
    !Number.isFinite(w.errorBudgetRemainingPct)
  ) {
    return "fast-burn-critical";
  }
  if (w.shortWindowBurnRate >= 14.4 && w.longWindowBurnRate >= 6.0) return "fast-burn-critical";
  if (w.shortWindowBurnRate >= 6.0 && w.longWindowBurnRate >= 3.0) return "slow-burn";
  if (w.errorBudgetRemainingPct <= 5) return "fast-burn-critical";
  return "none";
}

function scoreSuspect(commit: CandidateCommit, burn: SloBurnWindow): SuspectRanking {
  let score = 0;
  const reasons: string[] = [];
  if (commit.touchedServices.includes(burn.service)) {
    score += 50;
    reasons.push(`touched service ${burn.service}`);
  }
  const routeToken = burn.failingRoute.split("/").filter(Boolean)[0] ?? "";
  if (
    routeToken &&
    commit.touchedFiles.some((f) => f.toLowerCase().includes(routeToken.toLowerCase()))
  ) {
    score += 25;
    reasons.push(`touched route-matching file (${routeToken})`);
  }
  const detectMs = Date.parse(burn.detectedAtIso);
  const deployMs = Date.parse(commit.deployedAtIso);
  if (Number.isFinite(detectMs) && Number.isFinite(deployMs) && deployMs <= detectMs) {
    const mins = (detectMs - deployMs) / 60_000;
    if (mins <= 60) {
      score += 25;
      reasons.push(`deployed ${Math.round(mins)}m before breach`);
    } else if (mins <= 360) {
      score += 10;
      reasons.push(`deployed ${Math.round(mins / 60)}h before breach`);
    }
  }
  return { sha: commit.sha, score, reasons };
}

function noopPlan(burn: SloBurnWindow): SelfHealPlan {
  return {
    schema: "sre-self-heal-plan-v1",
    triggered: false,
    severity: "none",
    topSuspect: null,
    rankedSuspects: [],
    canaryStepsPct: [],
    requiresHumanApproval: false,
    action: "noop",
    planDigest: sha256Hex(JSON.stringify(["noop", burn.service, burn.detectedAtIso])),
  };
}

export function planSelfHealingRemediation(
  burn: SloBurnWindow,
  commits: readonly CandidateCommit[],
  opts: { readonly blastRadiusPct: number; readonly z3HotfixProved: boolean },
): SelfHealPlan {
  const severity = classifySloBurn(burn);
  if (severity === "none") return noopPlan(burn);
  const ranked = commits.map((c) => scoreSuspect(c, burn)).sort((a, b) => b.score - a.score);
  const top = ranked[0] && ranked[0].score > 0 ? ranked[0] : null;
  const unsafeBlast =
    !Number.isFinite(opts.blastRadiusPct) || opts.blastRadiusPct < 0 || opts.blastRadiusPct > 10;
  const requiresHumanApproval =
    unsafeBlast || !opts.z3HotfixProved || severity === "fast-burn-critical";
  const action =
    severity === "fast-burn-critical" && top ? "fenced-canary-rollback" : "open-verified-hotfix-pr";
  const canaryStepsPct = severity === "fast-burn-critical" ? [5, 25, 100] : [1, 10, 50, 100];
  return {
    schema: "sre-self-heal-plan-v1",
    triggered: true,
    severity,
    topSuspect: top,
    rankedSuspects: ranked,
    canaryStepsPct,
    requiresHumanApproval,
    action,
    planDigest: sha256Hex(
      JSON.stringify([burn.service, severity, top?.sha ?? null, action, requiresHumanApproval]),
    ),
  };
}
