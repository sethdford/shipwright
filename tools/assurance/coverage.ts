/** Line coverage of `src/` from the lcov reports of several test runs. */
export interface Lines {
  readonly covered: number;
  readonly total: number;
}

/** Adds one lcov report: a line counts as covered when any of the runs reached it. */
export function addReport(
  hits: Map<string, Map<number, boolean>>,
  lcov: string,
  name = (file: string): string => file,
): void {
  let lines = new Map<number, boolean>();
  for (const row of lcov.split("\n")) {
    if (row.startsWith("SF:")) {
      const file = name(row.slice(3).trim());
      lines = hits.get(file) ?? new Map();
      hits.set(file, lines);
    } else if (row.startsWith("DA:")) {
      const [line = "", count = ""] = row.slice(3).split(",");
      lines.set(Number(line), lines.get(Number(line)) === true || Number(count) > 0);
    }
  }
}

/** One lcov report with everything that was added. */
export function toReport(hits: ReadonlyMap<string, ReadonlyMap<number, boolean>>): string {
  const files = [...hits].map(([file, lines]) => {
    const rows = [...lines].map(([line, covered]) => `DA:${line},${covered ? 1 : 0}`);
    return [`SF:${file}`, ...rows, "end_of_record"].join("\n");
  });
  return `${files.join("\n")}\n`;
}

export function lineTotals(
  hits: ReadonlyMap<string, ReadonlyMap<number, boolean>>,
): ReadonlyMap<string, Lines> {
  return new Map(
    [...hits].map(([file, lines]) => [
      file,
      { covered: [...lines.values()].filter(Boolean).length, total: lines.size },
    ]),
  );
}
