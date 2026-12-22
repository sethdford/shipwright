/** Application use case for `shipwright spec-check` (F2: ports only). */
import type { FileReader } from "../../../shared/kernel/ports";
import { extractSpecInvariants, synthesizePropertyTestFile } from "../domain/spec-properties";
import { parseSpecCheckArgs, verifySpec } from "../domain/spec-verify";
import { renderSpecCheckHelp, renderSpecReport } from "../domain/spec-verify-render";

export interface SpecCheckIO {
  out(line: string): void;
  err(line: string): void;
}

export async function runSpecCheck(
  args: readonly string[],
  files: FileReader,
  io: SpecCheckIO,
): Promise<number> {
  const emitProperties = args.includes("--emit-properties");
  const parsed = parseSpecCheckArgs(args);
  if (parsed.help) {
    io.out(renderSpecCheckHelp());
    return 0;
  }
  let text = parsed.text;
  if (text === null && parsed.file !== null) {
    const loaded = await files.readText(parsed.file);
    if (!loaded.ok) {
      io.err(`✗ Could not read spec file: ${parsed.file} (${loaded.error.message})`);
      return 1;
    }
    text = loaded.value;
  }
  if (text === null || !text.trim()) {
    io.err("✗ Provide a specification via --file <path> or --text <content>");
    return 1;
  }
  if (emitProperties) {
    const invariants = extractSpecInvariants(text);
    io.out(synthesizePropertyTestFile(parsed.file ?? "inline-spec.md", invariants));
    return 0;
  }
  const report = verifySpec(text, parsed.minScore);
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderSpecReport(report));
  if (report.verdict === "contradictory") return 1;
  if (parsed.strict && report.verdict !== "ready") return 1;
  return 0;
}
