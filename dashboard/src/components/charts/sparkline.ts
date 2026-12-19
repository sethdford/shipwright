// SVG Sparkline / Line Chart

export function renderSparkline(
  points: Array<number | { value: number }>,
  color: string,
  width: number,
  height: number,
): string {
  if (!points || points.length < 2) return "";
  const vals = points.map((p) => (typeof p === "object" ? p.value || 0 : p));
  const maxVal = Math.max(...vals);
  const minVal = Math.min(...vals);
  const range = maxVal - minVal || 1;
  const pad = 2;
  const w = width - pad * 2;
  const h = height - pad * 2;
  const path = vals
    .map((v, i) => `${i === 0 ? "M" : "L"}${(pad + (i / (vals.length - 1)) * w).toFixed(1)},${(pad + h - ((v - minVal) / range) * h).toFixed(1)}`)
    .join(" ");
  return (
    `<svg class="sparkline" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/></svg>`
  );
}

export function renderSVGLineChart(
  points: Array<Record<string, number>>,
  valueKey: string,
  color: string,
  width: number,
  height: number,
): string {
  if (!points || points.length < 2) return '<div class="empty-state"><p>Not enough data</p></div>';
  const vals = points.map((p) => p[valueKey] ?? p.value ?? 0);
  const maxVal = Math.max(1, ...vals);
  const pad = 20;
  const chartW = width - pad * 2;
  const chartH = height - pad * 2;
  let grid = "";
  for (let g = 0; g <= 4; g++) {
    const gy = pad + (g / 4) * chartH;
    grid += `<line x1="${pad}" y1="${gy}" x2="${width - pad}" y2="${gy}" stroke="#1a3a6a" stroke-width="0.5"/>`;
  }
  const path = vals
    .map((v, i) => `${i === 0 ? "M" : "L"}${(pad + (i / (vals.length - 1)) * chartW).toFixed(1)},${(pad + chartH - (v / maxVal) * chartH).toFixed(1)}`)
    .join(" ");
  const fillPath = `<path d="${path} L${pad + chartW},${pad + chartH} L${pad},${pad + chartH} Z" fill="${color}" opacity="0.1"/>`;
  const strokePath = `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
  return `<svg class="svg-line-chart" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">${grid}${fillPath}${strokePath}</svg>`;
}
