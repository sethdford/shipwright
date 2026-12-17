import { buildPsSnapshot, parsePsArgs, renderPsHelp, renderPsTable } from "../domain/ps";
import type { PsStore } from "../ports";

export interface PsResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `shipwright ps` against the injected `PsStore` port. */
export async function runPs(argv: readonly string[], store: PsStore): Promise<PsResult> {
  const parsed = parsePsArgs(argv);
  if (!parsed.ok) {
    return { exitCode: 1, stdout: "", stderr: `${parsed.error}\n${renderPsHelp()}` };
  }
  if (parsed.mode === "help") {
    return { exitCode: 0, stdout: renderPsHelp(), stderr: "" };
  }

  const panes = await store.listPanes();
  const snapshot = buildPsSnapshot(panes);
  if (parsed.mode === "json") {
    const payload = {
      timestamp: store.now().toISOString(),
      groups: snapshot.groups,
      summary: snapshot.summary,
    };
    return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: "" };
  }
  return { exitCode: 0, stdout: renderPsTable(snapshot, store.now()), stderr: "" };
}
