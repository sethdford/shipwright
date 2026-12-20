// Timeline tab - Canvas2D interactive timeline with scrub, playback, prediction overlays

import { CanvasRenderer, type CanvasScene } from "../canvas/renderer";
import * as api from "../core/api";
import { escapeHtml } from "../core/helpers";
import { colors } from "../design/tokens";
import type { FleetState, TimelineEntry, View } from "../types/api";
import { drawEntries, drawFooterControls, drawHoverTooltip, drawPlaybackCursor, drawTimeAxis } from "./timeline-draw";

let timelineRange = "24h";
let timelineCache: TimelineEntry[] | null = null;
let renderer: CanvasRenderer | null = null;
let scene: TimelineScene | null = null;

class TimelineScene implements CanvasScene {
  entries: TimelineEntry[] = [];
  earliest = 0;
  latest = 0;
  totalSpan = 1;
  width = 0;
  height = 0;
  scrollY = 0;
  hoverRow = -1;
  hoverX = -1;
  playbackTime = -1;
  isPlaying = false;
  playbackSpeed = 1;
  rowHeight = 44;
  headerHeight = 40;
  labelWidth = 160;

  setData(entries: TimelineEntry[]): void {
    this.entries = entries;
    this.earliest = Infinity;
    this.latest = -Infinity;
    for (const entry of entries) {
      for (const seg of entry.segments) {
        const s = new Date(seg.start).getTime();
        if (s < this.earliest) this.earliest = s;
        const e = seg.end ? new Date(seg.end).getTime() : Date.now();
        if (e > this.latest) this.latest = e;
      }
    }
    if (!Number.isFinite(this.earliest)) this.earliest = Date.now() - 3600000;
    if (!Number.isFinite(this.latest)) this.latest = Date.now();
    this.totalSpan = this.latest - this.earliest || 1;
    this.playbackTime = -1;
  }

  update(dt: number): void {
    if (!this.isPlaying || this.entries.length === 0) return;
    if (this.playbackTime < 0) this.playbackTime = this.earliest;
    this.playbackTime += dt * this.playbackSpeed * this.totalSpan * 0.1;
    if (this.playbackTime > this.latest) this.playbackTime = this.earliest;
  }

  draw(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.fillStyle = colors.bg.abyss;
    ctx.fillRect(0, 0, width, height);
    drawTimeAxis(ctx, this, width, height);
    drawPlaybackCursor(ctx, this, width, height);
    drawEntries(ctx, this, width, height);
    drawHoverTooltip(ctx, this, width);
    drawFooterControls(ctx, this, width, height);
  }

  onResize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  onMouseMove(x: number, y: number): void {
    const row = Math.floor((y - this.headerHeight + this.scrollY) / this.rowHeight);
    this.hoverRow = row >= 0 && row < this.entries.length ? row : -1;
    this.hoverX = x;
    if (renderer) renderer.getCanvas().style.cursor = this.hoverRow >= 0 ? "crosshair" : "default";
  }

  onMouseClick(x: number, y: number): void {
    if (y < this.headerHeight) {
      const pct = (x - this.labelWidth) / (this.width - this.labelWidth);
      if (pct >= 0 && pct <= 1) this.playbackTime = this.earliest + pct * this.totalSpan;
    } else if (x < 60 && y > this.height - 40) {
      this.isPlaying = !this.isPlaying;
    }
  }

  onMouseWheel(delta: number): void {
    const maxScroll = Math.max(0, this.entries.length * this.rowHeight - (this.height - this.headerHeight));
    this.scrollY = Math.max(0, Math.min(maxScroll, this.scrollY + delta * 0.5));
  }
}

function setupTimelineControls(): void {
  const select = document.getElementById("timeline-range") as HTMLSelectElement | null;
  if (!select || select.dataset.wired) return;
  select.dataset.wired = "1";
  select.addEventListener("change", () => {
    timelineRange = select.value || "24";
    fetchTimeline();
  });
}

function fetchTimeline(): void {
  api
    .fetchTimeline(timelineRange)
    .then((data) => {
      timelineCache = Array.isArray(data) ? data : [];
      if (scene) scene.setData(timelineCache);
    })
    .catch((err) => {
      const container = document.getElementById("gantt-chart");
      if (container) container.innerHTML = `<div class="empty-state"><p>Failed to load: ${escapeHtml(String(err))}</p></div>`;
    });
}

export const timelineView: View = {
  init() {
    setupTimelineControls();
    const ganttChart = document.getElementById("gantt-chart");
    if (ganttChart) {
      ganttChart.innerHTML = "";
      ganttChart.style.height = "calc(100vh - 220px)";
      ganttChart.style.minHeight = "400px";
      ganttChart.style.position = "relative";
      renderer = new CanvasRenderer(ganttChart);
      scene = new TimelineScene();
      renderer.setScene(scene);
      renderer.start();
    }
    fetchTimeline();
  },
  render(_data: FleetState) {
    if (!timelineCache) fetchTimeline();
  },
  destroy() {
    if (renderer) { renderer.destroy(); renderer = null; }
    scene = null;
  },
};
