// Shows a log without its terminal colors

import { escapeHtml } from "../core/helpers";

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
