/** The words of `shipwright optimize`. Pure (F1). */
import type { PastRun } from "../../../shared/kernel/past-runs";
import {
  type Comparison,
  type Group,
  MIN_GROUP,
  type SettingStudy,
  type StageShare,
  shareOfStages,
  studySettings,
} from "./optimize";
import { type Proposal, proposeTrial, type TrialResult } from "./trial";

export const OPTIMIZE_HELP = [
  "shipwright optimize — what earlier runs say about the settings, and a trial to prove it",
  "",
  "USAGE:",
  "  shipwright optimize <command> [args]",
  "",
  "COMMANDS:",
  "  report                         Compare the settings that runs had; name one thing to try",
  "  tune                           The same, and save it as last-report.txt",
  "  propose [<stage> <model>]      A trial of one cheaper model; without names, the best one to try",
  "      --runs <n>                 Runs for each side (default: enough to see a difference of 20 points)",
  "      --write                    Write it to .shipwright/trial.json; it starts when you commit that file",
  "  trial                          How the trial in .shipwright/trial.json stands",
  "  quality-index                  How many of the last 10 runs shipped",
  "  context-efficiency             How full the model's context gets",
  "  help                           Show this help",
].join("\n");

const percent = (x: number): string => `${Math.round(x * 100)}%`;
const points = (x: number): string => `${x > 0 ? "+" : ""}${Math.round(x * 100)}`;

function groupLine(name: string, g: Group): string {
  const time = g.usualSeconds === null ? "" : `, ${Math.round(g.usualSeconds / 60)} min`;
  const cost = g.costPerShippedUsd === null ? "" : `, $${g.costPerShippedUsd.toFixed(2)} for each`;
  return `    ${name}: ${g.shipped} of ${g.runs} runs shipped${time}${cost}`;
}

function comparisonLine(c: Comparison): string {
  const said =
    c.verdict === "too few runs"
      ? `too few runs to compare (it takes ${MIN_GROUP} of each)`
      : `${c.verdict}: ${points(c.gain)} points (95% interval ${points(c.low)} to ${points(c.high)})`;
  return `${groupLine(c.value, c)}; ${said}`;
}

const studyLines = (s: SettingStudy): string[] => [
  `  ${s.setting}`,
  groupLine(`${s.usual.value} (usual)`, s.usual),
  ...s.others.map(comparisonLine),
];

function shareLine({ stage, model, time, money }: StageShare): string {
  const cost = money === null ? "" : `, ${percent(money)} of the money`;
  const by = model ? ` (${model})` : "";
  return `    ${stage}: ${percent(time)} of the time${cost}${by}`;
}

export function proposalLines(p: Proposal | null): string[] {
  if (!p) return ["  Nothing to try: no stage with a known cost has a cheaper model left to try."];
  const { stage, model, runs } = p.trial;
  return [
    `  Try next: ${model} for ${stage}, which takes ${percent(p.money)} of the money now.`,
    `    shipwright optimize propose ${stage} ${model} --write`,
    `    Then commit .shipwright/trial.json. Every second run uses ${model}, until each side has ${runs} runs.`,
  ];
}

const CONCLUSIONS: Readonly<Record<TrialResult["verdict"], (r: TrialResult) => string>> = {
  running: ({ trial, usual, other }) =>
    `Still running: ${Math.min(usual.runs, other.runs)} of ${trial.runs} runs on each side. No verdict before that.`,
  adopt: ({ trial }) =>
    `Adopt it: ${trial.model} costs less and does not ship much less often. Set "model": "${trial.model}" for ${trial.stage} in the template, and delete .shipwright/trial.json.`,
  drop: ({ trial }) =>
    `Drop it: runs with ${trial.model} ship less often. Delete .shipwright/trial.json.`,
  keep: () =>
    "Keep the usual model: nothing shows that the other one is as good and cheaper. Delete .shipwright/trial.json.",
};

export const trialLines = (r: TrialResult): string[] => [
  `  Trial ${r.trial.id}: ${r.trial.model} for ${r.trial.stage}`,
  groupLine(r.usual.value, r.usual),
  groupLine(r.other.value, r.other),
  `    ${CONCLUSIONS[r.verdict](r)}`,
];

export function renderOptimizeReport(past: readonly PastRun[], trial: TrialResult | null): string {
  const { length: runs } = past;
  const shipped = past.filter((run) => run.shipped).length;
  const rate = runs > 0 ? ` (${shipped} succeeded, ${percent(shipped / runs)} pass rate)` : "";
  const studies = studySettings(past);
  const shares = shareOfStages(past).slice(0, 5);
  return [
    "Shipwright Self-Optimization Report",
    `  Outcomes analyzed:   ${runs}${rate}`,
    ...(studies.length > 0 ? ["", ...studies.flatMap(studyLines)] : []),
    ...(shares.length > 0
      ? ["", "  Where the last 20 runs spent it", ...shares.map(shareLine)]
      : []),
    "",
    ...(trial ? trialLines(trial) : proposalLines(proposeTrial(past))),
  ].join("\n");
}
