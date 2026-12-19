// ANSI terminal renderer for log streaming and live output

import { escapeHtml } from "../core/helpers";

const ANSI_COLORS: Record<string, string> = {
  "30": "#060a14",
  "31": "#f43f5e",
  "32": "#4ade80",
  "33": "#fbbf24",
  "34": "#0066ff",
  "35": "#7c3aed",
  "36": "#00d4ff",
  "37": "#e8ecf4",
  "90": "#5a6d8a",
  "91": "#f43f5e",
  "92": "#4ade80",
  "93": "#fbbf24",
  "94": "#0066ff",
  "95": "#7c3aed",
  "96": "#00d4ff",
  "97": "#e8ecf4",
};

const ANSI_STYLES: Record<string, string> = {
  "1": "font-weight:bold",
  "2": "opacity:0.7",
  "3": "font-style:italic",
  "4": "text-decoration:underline",
};

function applyAnsiCodes(codes: string[], state: { result: string; openSpans: number }): void {
  for (const code of codes) {
    if (code === "0" || code === "") {
      while (state.openSpans > 0) {
        state.result += "</span>";
        state.openSpans--;
      }
    } else if (ANSI_STYLES[code]) {
      state.result += `<span style="${ANSI_STYLES[code]}">`;
      state.openSpans++;
    } else if (ANSI_COLORS[code]) {
      state.result += `<span style="color:${ANSI_COLORS[code]}">`;
      state.openSpans++;
    }
  }
}

export function renderAnsiToHtml(text: string): string {
  const state = { result: "", openSpans: 0 };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\x1b" && text[i + 1] === "[") {
      const end = text.indexOf("m", i + 2);
      if (end !== -1) {
        applyAnsiCodes(text.substring(i + 2, end).split(";"), state);
        i = end;
        continue;
      }
    }
    state.result += escapeHtml(text[i]);
  }
  return state.result + "</span>".repeat(state.openSpans);
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

export function renderLogViewer(content: string): string {
  if (!content)
    return '<div class="empty-state"><p>No logs available</p></div>';
  const clean = stripAnsi(content);
  const lines = clean.split("\n");
  let html = '<div class="log-viewer">';
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const lower = lines[i].toLowerCase();
    const lineClass =
      lower.indexOf("error") !== -1 || lower.indexOf("fail") !== -1
        ? " log-line-error"
        : "";
    html +=
      `<div class="log-line${lineClass}">` +
      `<span class="log-line-num">${lineNum}</span>` +
      `<span class="log-line-text">${escapeHtml(lines[i])}</span></div>`;
  }
  html += "</div>";
  return html;
}

export class LiveTerminal {
  private container: HTMLElement;
  private lines: string[] = [];
  private autoScroll = true;
  private maxLines = 5000;

  constructor(container: HTMLElement) {
    this.container = container;
    this.container.classList.add("live-terminal");
  }

  append(text: string): void {
    const newLines = text.split("\n");
    this.lines.push(...newLines);
    if (this.lines.length > this.maxLines) {
      this.lines = this.lines.slice(-this.maxLines);
    }
    this.render();
  }

  clear(): void {
    this.lines = [];
    this.render();
  }

  private render(): void {
    const html = this.lines
      .map((line, i) => {
        const rendered = renderAnsiToHtml(line);
        return `<div class="terminal-line"><span class="terminal-line-num">${i + 1}</span><span class="terminal-line-text">${rendered}</span></div>`;
      })
      .join("");
    this.container.innerHTML = html;

    if (this.autoScroll) {
      this.container.scrollTop = this.container.scrollHeight;
    }
  }

  setAutoScroll(enabled: boolean): void {
    this.autoScroll = enabled;
  }

  destroy(): void {
    this.container.innerHTML = "";
    this.lines = [];
  }
}
