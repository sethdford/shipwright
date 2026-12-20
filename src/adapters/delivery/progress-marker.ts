import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { LoopProgressMarkerPort, ProgressKind } from "../../contexts/delivery";

/**
 * Writes the run-scoped CI progress marker (`PROGRESS_LAST_FILE` + `PROGRESS_MARKER_FILE`, W2-06):
 *   `<!-- SHIPWRIGHT-PROGRESS: <run_id> <last-movement-iso|none> verdict=<verdict> -->`
 * Timestamp advances ONLY on `"progressing"` or `"converged"`.
 */
export class FileProgressMarkerWriter implements LoopProgressMarkerPort {
  constructor(
    private readonly lastFile: string,
    private readonly markerFile: string,
    private readonly runId: string,
  ) {}

  async record(verdict: ProgressKind, recordedAtIso: string): Promise<void> {
    if (verdict === "progressing" || verdict === "converged") {
      const tmp = `${this.lastFile}.tmp`;
      writeFileSync(tmp, `${recordedAtIso}\n`, "utf8");
      renameSync(tmp, this.lastFile);
    }
    let last = "none";
    if (existsSync(this.lastFile)) {
      const stored = readFileSync(this.lastFile, "utf8").trim();
      if (stored) last = stored;
    }
    const markerTmp = `${this.markerFile}.tmp`;
    writeFileSync(
      markerTmp,
      `<!-- SHIPWRIGHT-PROGRESS: ${this.runId} ${last} verdict=${verdict} -->\n`,
      "utf8",
    );
    renameSync(markerTmp, this.markerFile);
  }
}
