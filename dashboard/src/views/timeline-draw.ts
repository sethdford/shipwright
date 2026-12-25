// Canvas2D drawing helpers for TimelineScene (extracted from views/timeline.ts)
import { drawRoundRect, drawText } from "../canvas/renderer";
import { formatDuration, issueLabel, padZero } from "../core/helpers";
import { colors, STAGE_HEX } from "../design/tokens";
import type { TimelineEntry, TimelineSegment } from "../types/api";

export interface TimelineGeometry {
  entries: TimelineEntry[];
  earliest: number;
  totalSpan: number;
  rowHeight: number;
  headerHeight: number;
  labelWidth: number;
  scrollY: number;
  hoverRow: number;
  hoverX: number;
  playbackTime: number;
  isPlaying: boolean;
  playbackSpeed: number;
}

export function drawTimeAxis(ctx: CanvasRenderingContext2D, g: TimelineGeometry, width: number, height: number): void {
  const trackWidth = width - g.labelWidth;
  ctx.fillStyle = colors.bg.deep;
  ctx.fillRect(0, 0, width, g.headerHeight);
  const tickCount = Math.max(4, Math.floor(trackWidth / 100));
  for (let i = 0; i <= tickCount; i++) {
    const d = new Date(g.earliest + (i / tickCount) * g.totalSpan);
    const label = `${padZero(d.getHours())}:${padZero(d.getMinutes())}`;
    const x = g.labelWidth + (i / tickCount) * trackWidth;
    ctx.strokeStyle = `${colors.bg.foam}40`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, g.headerHeight);
    ctx.lineTo(x, height);
    ctx.stroke();
    drawText(ctx, label, x, 12, { font: "monoSm", color: colors.text.muted, align: "center" });
  }
}

export function drawPlaybackCursor(ctx: CanvasRenderingContext2D, g: TimelineGeometry, width: number, height: number): void {
  if (g.playbackTime < 0) return;
  const cursorX = g.labelWidth + ((g.playbackTime - g.earliest) / g.totalSpan) * (width - g.labelWidth);
  ctx.strokeStyle = colors.accent.cyan;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cursorX, g.headerHeight);
  ctx.lineTo(cursorX, height);
  ctx.stroke();
  const d = new Date(g.playbackTime);
  const label = `${padZero(d.getHours())}:${padZero(d.getMinutes())}:${padZero(d.getSeconds())}`;
  ctx.fillStyle = colors.accent.cyan;
  drawRoundRect(ctx, cursorX - 30, 2, 60, 16, 4);
  ctx.fill();
  drawText(ctx, label, cursorX, 4, { font: "monoSm", color: colors.bg.abyss, align: "center" });
}

function drawEntryRow(
  ctx: CanvasRenderingContext2D,
  g: TimelineGeometry,
  entry: TimelineEntry,
  index: number,
  width: number,
): void {
  const y = g.headerHeight + index * g.rowHeight - g.scrollY;
  const isHovered = index === g.hoverRow;
  if (isHovered) {
    ctx.fillStyle = `${colors.bg.surface}60`;
    ctx.fillRect(0, y, width, g.rowHeight);
  }
  ctx.strokeStyle = `${colors.bg.foam}20`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + g.rowHeight);
  ctx.lineTo(width, y + g.rowHeight);
  ctx.stroke();
  const titleLabel = entry.title ? ` ${entry.title.substring(0, 20)}` : "";
  drawText(ctx, `${issueLabel(entry.issue)}${titleLabel}`, 12, y + 14, {
    font: "caption",
    color: isHovered ? colors.text.primary : colors.text.secondary,
    maxWidth: g.labelWidth - 20,
  });
  const lastSeg = entry.segments[entry.segments.length - 1];
  ctx.fillStyle = lastSeg?.status === "failed" ? colors.semantic.error : lastSeg?.status === "complete" ? colors.semantic.success : colors.accent.cyan;
  ctx.beginPath();
  ctx.arc(g.labelWidth - 16, y + g.rowHeight / 2, 4, 0, Math.PI * 2);
  ctx.fill();
  drawStageBars(ctx, g, entry.segments, y, width - g.labelWidth);
}

/** A stage that waits for a person is faint: nothing works on it. */
const SEGMENT_ALPHA = { complete: 0.85, running: 0.85, failed: 0.5, waiting: 0.25 } as const;

function drawStageBars(
  ctx: CanvasRenderingContext2D,
  g: TimelineGeometry,
  segments: TimelineSegment[],
  y: number,
  trackWidth: number,
): void {
  const barY = y + 8;
  const barH = g.rowHeight - 16;
  for (const stage of segments) {
    const start = new Date(stage.start).getTime();
    const end = stage.end ? new Date(stage.end).getTime() : Date.now();
    const left = g.labelWidth + ((start - g.earliest) / g.totalSpan) * trackWidth;
    const barW = Math.max(3, ((end - start) / g.totalSpan) * trackWidth);
    ctx.fillStyle = (STAGE_HEX as Record<string, string>)[stage.stage] || colors.text.muted;
    ctx.globalAlpha = SEGMENT_ALPHA[stage.status];
    drawRoundRect(ctx, left, barY, barW, barH, 3);
    ctx.fill();
    ctx.globalAlpha = 1;
    if (barW > 40) drawText(ctx, stage.stage, left + 4, barY + 4, { font: "tiny", color: colors.bg.abyss, maxWidth: barW - 8 });
  }
}

export function drawEntries(ctx: CanvasRenderingContext2D, g: TimelineGeometry, width: number, height: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, g.headerHeight, width, height - g.headerHeight);
  ctx.clip();
  for (let i = 0; i < g.entries.length; i++) {
    const y = g.headerHeight + i * g.rowHeight - g.scrollY;
    if (y + g.rowHeight >= g.headerHeight && y <= height) drawEntryRow(ctx, g, g.entries[i], i, width);
  }
  ctx.restore();
}

export function drawHoverTooltip(ctx: CanvasRenderingContext2D, g: TimelineGeometry, width: number): void {
  if (g.hoverRow < 0 || g.hoverRow >= g.entries.length || g.hoverX < g.labelWidth) return;
  const entry = g.entries[g.hoverRow];
  const hoverTime = g.earliest + ((g.hoverX - g.labelWidth) / (width - g.labelWidth)) * g.totalSpan;
  const seg = entry.segments.find((s) => {
    const ss = new Date(s.start).getTime();
    const se = s.end ? new Date(s.end).getTime() : Date.now();
    return hoverTime >= ss && hoverTime <= se;
  });
  if (!seg) return;
  const tooltipY = g.headerHeight + g.hoverRow * g.rowHeight - g.scrollY - 30;
  const dur = (seg.end ? new Date(seg.end).getTime() : Date.now()) - new Date(seg.start).getTime();
  const how = { complete: "", running: ", still running", failed: ", failed", waiting: ", waiting for you" }[seg.status];
  const text = `${seg.stage}: ${formatDuration(dur / 1000)}${how}`;
  const tw = ctx.measureText(text).width + 16;
  ctx.fillStyle = colors.bg.ocean;
  drawRoundRect(ctx, g.hoverX - tw / 2, tooltipY, tw, 22, 4);
  ctx.fill();
  ctx.strokeStyle = colors.accent.cyanDim;
  ctx.lineWidth = 1;
  drawRoundRect(ctx, g.hoverX - tw / 2, tooltipY, tw, 22, 4);
  ctx.stroke();
  drawText(ctx, text, g.hoverX, tooltipY + 5, { font: "monoSm", color: colors.text.primary, align: "center" });
}

export function drawFooterControls(ctx: CanvasRenderingContext2D, g: TimelineGeometry, width: number, height: number): void {
  const y = height - 30;
  drawText(ctx, `${g.isPlaying ? "||" : "\u25B6"} ${g.playbackSpeed}x`, 12, y, { font: "caption", color: colors.text.muted });
  drawText(ctx, `${g.entries.length} pipeline${g.entries.length !== 1 ? "s" : ""}`, width - 12, y, {
    font: "caption",
    color: colors.text.muted,
    align: "right",
  });
}
