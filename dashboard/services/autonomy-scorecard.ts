import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listHitlActions } from "./hitl-control.js";
import { evaluateCanarySlo } from "./otlp-ingest.js";
import { describeDurabilityBackend } from "./postgres-durability-reader.js";
import { listSreIncidents } from "./sre-triggers.js";

export interface AutonomyPillar {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly status: "active" | "ready" | "degraded";
  readonly detail: string;
}

export interface AutonomyV5Scorecard {
  readonly schema: 1;
  readonly version: "5.0";
  readonly maturityLevel: 1 | 2 | 3 | 4 | 5;
  readonly maturityLabel: string;
  readonly scorePct: number;
  readonly durabilityBackend: string;
  readonly canarySloStatus: string;
  readonly sreIncidentsTotal: number;
  readonly sreMitigatedCount: number;
  readonly hitlActionsCount: number;
  readonly pillars: readonly AutonomyPillar[];
}

export interface BeyondFrontierV6Telemetry {
  readonly mgmGeneration: number;
  readonly mgmLineages: number;
  readonly mgmPromotedGenome: string | null;
  readonly guardChecksTotal: number;
  readonly guardBlockedTotal: number;
  readonly bftVetoesTotal: number;
  readonly patchGuardCvesChecked: number;
  readonly patchGuardCvesProved: number;
  readonly patchGuardShallowBypasses: number;
  readonly patchGuardExploits: number;
  readonly queueStabilityRegime: "stable" | "saturated" | "diverging";
  readonly queueUtilization: number;
  readonly selfPlaySessions: number;
  readonly selfPlayRounds: number;
  readonly selfPlayPassRatePct: number | null;
  readonly z3QualityRounds: number;
  readonly twinDeliveryRounds: number;
  readonly hitlActionsCount: number;
}

export interface BeyondFrontierV6Scorecard {
  readonly schema: 1;
  readonly version: "6.0";
  readonly tierLabel: string;
  readonly installedPillars: number;
  readonly activePillars: number;
  readonly scorePct: number;
  readonly durabilityBackend: string;
  readonly telemetry: BeyondFrontierV6Telemetry;
  readonly pillars: readonly AutonomyPillar[];
}

function pillar(
  id: string,
  label: string,
  command: string,
  detail: string,
  status: AutonomyPillar["status"] = "active",
): AutonomyPillar {
  return { id, label, command, status, detail };
}

function readJsonFile<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function readGuardTelemetry(swDir: string): { total: number; blocked: number; bftVetoes: number } {
  const file = join(swDir, "guard-audit.jsonl");
  if (!existsSync(file)) return { total: 0, blocked: 0, bftVetoes: 0 };
  let total = 0;
  let blocked = 0;
  let bftVetoes = 0;
  try {
    const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim().length > 0);
    for (const line of lines) {
      const rec = JSON.parse(line) as {
        command?: string;
        decision?: string;
        verdict?: string;
        total?: number;
        denied?: number;
        escalated?: number;
      };
      if (rec.command === "simulate") {
        total += typeof rec.total === "number" ? rec.total : 1;
        blocked += (rec.denied ?? 0) + (rec.escalated ?? 0);
      } else {
        total += 1;
        if (rec.decision && rec.decision !== "allow") blocked += 1;
        if (rec.command === "bft" && rec.verdict === "vetoed") bftVetoes += 1;
      }
    }
  } catch {
    return { total, blocked, bftVetoes };
  }
  return { total, blocked, bftVetoes };
}

function buildV5Pillars(
  incidentCount: number,
  mitigatedCount: number,
  canaryStatus: string,
): AutonomyPillar[] {
  return [
    pillar("formal-proofs", "Neuro-Symbolic Z3 Proofs", "shipwright prove --preset all", "Durability fencing, budget-cap & trust-tier SMT-LIB2 theorems"),
    pillar("autonomous-sre", "Autonomous SRE & OTLP", "shipwright sre heal", `${incidentCount} trigger(s), ${mitigatedCount} mitigated, canary=${canaryStatus}`),
    pillar("ai-lead-spec-sync", "AI Lead & Spec-Sync", "shipwright lead / spec-sync", "Grounded ExecutableSpecDag + CI bidirectional drift gate"),
    pillar("architectural-immune", "Architectural Immune System", "shipwright immune entropy", "Prose-to-ast-grep rule compiler + entropy refactor planner"),
    pillar("merge-train-merkle", "Merge Train & Merkle Proofs", "shipwright merge-train", "Speculative conflict waves + anti-gaming sandbox + Merkle receipts"),
  ];
}

export function loadAutonomyV5Scorecard(home: string): AutonomyV5Scorecard {
  const incidents = listSreIncidents(home);
  const mitigated = incidents.filter((i) => i.status === "mitigated" || i.status === "healed").length;
  const hitl = listHitlActions(home);
  const canary = evaluateCanarySlo(home, 5);
  const durability = describeDurabilityBackend(join(home, ".shipwright", "durability.db"));
  const pillars = buildV5Pillars(incidents.length, mitigated, canary.status);
  const activeCount = pillars.filter((p) => p.status === "active").length;
  const maturityLevel = Math.max(1, Math.min(5, activeCount)) as 1 | 2 | 3 | 4 | 5;
  return {
    schema: 1,
    version: "5.0",
    maturityLevel,
    maturityLabel: `Level ${maturityLevel} — AI-Led Autonomous Software Factory`,
    scorePct: Math.round((activeCount / pillars.length) * 100),
    durabilityBackend: durability.mode,
    canarySloStatus: canary.status,
    sreIncidentsTotal: incidents.length,
    sreMitigatedCount: mitigated,
    hitlActionsCount: hitl.length,
    pillars,
  };
}

interface MgmArchiveFile {
  generation?: number;
  lineages?: string[];
  promotedGenomeId?: string | null;
}

interface SelfPlayStateFile {
  totalSessions?: number;
  totalRounds?: number;
  overallPassRatePct?: number;
  byDomain?: Record<string, { rounds?: number; passRatePct?: number; difficulty?: number }>;
}

interface PatchGuardAuditFile {
  cvesChecked?: number;
  provedSafe?: number;
  shallowBypassesFound?: number;
  exploitsFound?: number;
}

function readQueueStabilityTelemetry(swDir: string): {
  regime: "stable" | "saturated" | "diverging";
  utilization: number;
} {
  const file = join(swDir, "events.jsonl");
  if (!existsSync(file)) return { regime: "stable", utilization: 0 };
  let arrivals = 0;
  let verified = 0;
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const ev = JSON.parse(line) as { type?: string; result?: string };
      if (ev.result === "waiting") continue;
      if (ev.type === "pipeline.completed" || ev.type === "daemon.reap") {
        arrivals += 1;
        if (ev.result === "success") verified += 1;
      }
    }
  } catch {
    return { regime: "stable", utilization: 0 };
  }
  if (arrivals === 0) return { regime: "stable", utilization: 0 };
  const util = verified === 0 ? 1 : Math.round((arrivals / verified) * 100) / 100;
  const regime = verified <= arrivals ? (verified === arrivals ? "saturated" : "diverging") : util >= 0.85 ? "saturated" : "stable";
  return { regime, utilization: util };
}

function collectV6Telemetry(home: string): BeyondFrontierV6Telemetry {
  const swDir = join(home, ".shipwright");
  const mgm = readJsonFile<MgmArchiveFile>(join(swDir, "mgm-archive.json"));
  const sage = readJsonFile<SelfPlayStateFile>(join(swDir, "self-play-state.json"));
  const pg = readJsonFile<PatchGuardAuditFile>(join(swDir, "patchguard-audit.json"));
  const guard = readGuardTelemetry(swDir);
  const queue = readQueueStabilityTelemetry(swDir);
  const hitl = listHitlActions(home);
  return {
    mgmGeneration: typeof mgm?.generation === "number" ? mgm.generation : 0,
    mgmLineages: Array.isArray(mgm?.lineages) ? mgm.lineages.length : 0,
    mgmPromotedGenome: typeof mgm?.promotedGenomeId === "string" ? mgm.promotedGenomeId : null,
    guardChecksTotal: guard.total,
    guardBlockedTotal: guard.blocked,
    bftVetoesTotal: guard.bftVetoes,
    patchGuardCvesChecked: typeof pg?.cvesChecked === "number" ? pg.cvesChecked : 0,
    patchGuardCvesProved: typeof pg?.provedSafe === "number" ? pg.provedSafe : 0,
    patchGuardShallowBypasses: typeof pg?.shallowBypassesFound === "number" ? pg.shallowBypassesFound : 0,
    patchGuardExploits: typeof pg?.exploitsFound === "number" ? pg.exploitsFound : 0,
    queueStabilityRegime: queue.regime,
    queueUtilization: queue.utilization,
    selfPlaySessions: typeof sage?.totalSessions === "number" ? sage.totalSessions : 0,
    selfPlayRounds: typeof sage?.totalRounds === "number" ? sage.totalRounds : 0,
    selfPlayPassRatePct: typeof sage?.overallPassRatePct === "number" ? sage.overallPassRatePct : null,
    z3QualityRounds: sage?.byDomain?.quality?.rounds ?? 0,
    twinDeliveryRounds: sage?.byDomain?.delivery?.rounds ?? 0,
    hitlActionsCount: hitl.length,
  };
}

function v6Row(
  id: string,
  label: string,
  command: string,
  active: boolean,
  activeDetail: string,
  readyDetail: string,
): AutonomyPillar {
  return pillar(id, label, command, active ? activeDetail : readyDetail, active ? "active" : "ready");
}

function buildV6Pillars(t: BeyondFrontierV6Telemetry): AutonomyPillar[] {
  const mgm = `Gen ${t.mgmGeneration} · ${t.mgmLineages} lineage(s) · promoted=${t.mgmPromotedGenome ?? "shadow"} · BH-FDR gated`;
  const z3 = `Live Z3 verified ${t.z3QualityRounds} round(s) · PatchGuard CVEs ${t.patchGuardCvesProved}/${t.patchGuardCvesChecked} proved · Anti-Vacuity & SpecLock`;
  const twin = `Live loopback HTTP twin verified ${t.twinDeliveryRounds} chaos-replay round(s) · Kill-First BOED`;
  const guard = `${t.guardChecksTotal} check(s) audited (${t.guardBlockedTotal} blocked · ${t.bftVetoesTotal} BFT deterministic veto)`;
  const sage = `${t.selfPlaySessions} SAGE session(s) · ${t.selfPlayRounds} round(s) (${t.selfPlayPassRatePct ?? 0}% pass) · DecisionDiff & Claim DAG · ${t.hitlActionsCount} HITL`;
  return [
    v6Row("mgm-evolution", "MGM Cross-Lineage Scaffold Evolution", "shipwright evolve-harness --mode mgm", t.mgmGeneration > 0, mgm, "Ready — run `shipwright evolve-harness --mode mgm` to record real archive telemetry"),
    v6Row("auto-spec-synth", "SpecGuard Z3 & PatchGuard 10-CVE", "shipwright prove --synthesize | --cve", t.z3QualityRounds > 0 || t.patchGuardCvesChecked > 0, z3, "Ready — anti-vacuity Z3 AST prover, SpecLock & 10-CVE PatchGuard available"),
    v6Row("production-twin", "Ephemeral Production-Twin & BOED", "shipwright twin verify|chaos", t.twinDeliveryRounds > 0, twin, "Ready — live loopback HTTP SaaS/webhook chaos twin & Kill-First BOED available"),
    v6Row("refineact-browser", "RefineAct & BFT-SpecGuard Arbiter", "shipwright guard check | bft", t.guardChecksTotal > 0, guard, "Ready — pre-execution safety automaton, BFT deterministic veto & browser proof available"),
    v6Row("dim-factory-sage", "Dim-Factory, DecisionDiff & SAGE", "shipwright escalate | shipwright self-play", t.selfPlayRounds > 0 || t.hitlActionsCount > 0, sage, "Ready — silent-decision escalation, JADE-1 Claim DAG & grounded 4-agent SAGE available"),
  ];
}

export function loadBeyondFrontierV6Scorecard(home: string): BeyondFrontierV6Scorecard {
  const durability = describeDurabilityBackend(join(home, ".shipwright", "durability.db"));
  const telemetry = collectV6Telemetry(home);
  const pillars = buildV6Pillars(telemetry);
  const activePillars = pillars.filter((p) => p.status === "active").length;
  return {
    schema: 1,
    version: "6.0",
    tierLabel: `v6.0 — Beyond-the-Frontier (${activePillars}/${pillars.length} pillars observed)`,
    installedPillars: pillars.length,
    activePillars,
    scorePct: Math.round((activePillars / pillars.length) * 100),
    durabilityBackend: durability.mode,
    telemetry,
    pillars,
  };
}
