// SVG Pipeline Stage Visualization

import { escapeHtml } from "../../core/helpers";
import { STAGE_SHORT, STAGES, type StageName } from "../../design/tokens";
import type { PipelineInfo } from "../../types/api";

function renderStageNode(
  stage: StageName,
  cx: number,
  yCenter: number,
  yLabel: number,
  nodeR: number,
  isDone: boolean,
  isActive: boolean,
  isFailed: boolean,
): string {
  const fill = isDone ? "#4ade80" : isFailed ? "#f43f5e" : isActive ? "#00d4ff" : "#0d1f3c";
  const stroke = isDone ? "#4ade80" : isFailed ? "#f43f5e" : isActive ? "#00d4ff" : "#1a3a6a";
  const text = isDone ? "#060a14" : isFailed ? "#fff" : isActive ? "#060a14" : "#5a6d8a";
  let out = "";
  if (isActive && !isFailed) {
    out +=
      `<circle cx="${cx}" cy="${yCenter}" r="${nodeR + 4}" fill="none" stroke="${stroke}" stroke-width="1" opacity="0.3" class="stage-node-active">` +
      `<animate attributeName="r" values="${nodeR + 2};${nodeR + 6};${nodeR + 2}" dur="2s" repeatCount="indefinite"/>` +
      `<animate attributeName="opacity" values="0.3;0.1;0.3" dur="2s" repeatCount="indefinite"/></circle>`;
  }
  out += `<circle cx="${cx}" cy="${yCenter}" r="${nodeR}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`;
  out += `<text x="${cx}" y="${yCenter + 4}" text-anchor="middle" fill="${text}" font-family="'JetBrains Mono', monospace" font-size="8" font-weight="600">${STAGE_SHORT[stage]}</text>`;
  out += `<text x="${cx}" y="${yLabel}" text-anchor="middle" fill="#5a6d8a" font-family="'JetBrains Mono', monospace" font-size="7">${escapeHtml(stage === "compound_quality" ? "quality" : stage)}</text>`;
  return out;
}

export function renderPipelineSVG(pipeline: PipelineInfo): string {
  const stagesDone = pipeline.stagesDone || [];
  const currentStage = pipeline.stage || "";
  const failed = pipeline.status === "failed";
  const nodeSpacing = 80;
  const nodeR = 14;
  const svgWidth = STAGES.length * nodeSpacing + 40;
  const svgHeight = 72;
  const yCenter = 28;
  const yLabel = 60;
  let svg = `<svg class="pipeline-svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" height="${svgHeight}" xmlns="http://www.w3.org/2000/svg">`;

  for (let i = 0; i < STAGES.length - 1; i++) {
    const x1 = 20 + i * nodeSpacing + nodeR;
    const x2 = 20 + (i + 1) * nodeSpacing - nodeR;
    const isDone = stagesDone.indexOf(STAGES[i]) !== -1;
    const lineColor = isDone ? "#4ade80" : "#1a3a6a";
    const dashAttr = isDone ? "" : ' stroke-dasharray="4,3"';
    svg += `<line x1="${x1}" y1="${yCenter}" x2="${x2}" y2="${yCenter}" stroke="${lineColor}" stroke-width="2"${dashAttr}/>`;
  }
  for (let i = 0; i < STAGES.length; i++) {
    const s = STAGES[i];
    const isActive = s === currentStage;
    svg += renderStageNode(s, 20 + i * nodeSpacing, yCenter, yLabel, nodeR, stagesDone.indexOf(s) !== -1, isActive, failed && isActive);
  }
  return `${svg}</svg>`;
}

export function renderDoraGrades(
  dora: Record<string, { grade: string; value: number; unit: string }> | null | undefined,
): string {
  if (!dora) return "";
  const metrics = [
    { key: "deploy_freq", label: "Deploy Frequency" },
    { key: "lead_time", label: "Lead Time" },
    { key: "cfr", label: "Change Failure Rate" },
    { key: "mttr", label: "Mean Time to Recovery" },
    { key: "rework_rate", label: "Rework Rate" },
  ];
  let html = '<div class="dora-grades-row">';
  for (const m of metrics) {
    const d = (
      dora as Record<string, { grade?: string; value?: number | null; unit?: string } | undefined>
    )[m.key];
    if (!d) continue;
    const grade = (d.grade || "N/A").toLowerCase();
    html +=
      `<div class="dora-grade-card">` +
      `<span class="dora-grade-label">${escapeHtml(m.label)}</span>` +
      `<span class="dora-badge dora-${grade}">${escapeHtml(d.grade || "N/A")}</span>` +
      `<span class="dora-grade-value">${d.value != null ? d.value.toFixed(1) : "\u2014"} ${escapeHtml(d.unit || "")}</span>` +
      `</div>`;
  }
  return `${html}</div>`;
}
