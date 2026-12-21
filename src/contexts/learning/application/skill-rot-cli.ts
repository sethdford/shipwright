/**
 * F2 Application Handler for `shipwright rules audit-skills`
 * (v11.0 Pillar 3: Repo2Skill-Evo Silent Skill-Rot Detector, arXiv:2608.21964).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  auditSkillFreshness,
  extractSkillReferences,
  parseSkillName,
  type SkillDocument,
  type SkillRotReport,
} from "../domain/skill-rot";

export interface SkillRotCliIO {
  out(text: string): void;
  err(text: string): void;
}

async function loadPackageScripts(ws: WorkspaceStore): Promise<Set<string>> {
  const raw = await ws.readText("package.json");
  if (!raw) return new Set();
  try {
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
    return new Set(Object.keys(pkg.scripts ?? {}));
  } catch {
    return new Set();
  }
}

async function loadCliCommands(ws: WorkspaceStore): Promise<Set<string>> {
  const raw = await ws.readText("docs/plans/port/progress.json");
  if (!raw) return new Set();
  try {
    const entries = JSON.parse(raw) as { command?: string; aliases?: string[] }[];
    const set = new Set<string>();
    for (const e of entries) {
      if (e.command) set.add(e.command);
      for (const a of e.aliases ?? []) set.add(a);
    }
    return set;
  } catch {
    return new Set();
  }
}

async function loadSkillDocs(ws: WorkspaceStore, dir: string): Promise<SkillDocument[]> {
  const names = await ws.listDir(dir);
  const docs: SkillDocument[] = [];
  for (const name of names) {
    const skillPath = `${dir}/${name}/SKILL.md`;
    const content = await ws.readText(skillPath);
    if (content !== null) {
      docs.push({ path: skillPath, name: parseSkillName(skillPath, content), content });
    }
  }
  return docs;
}

function renderHumanReport(report: SkillRotReport): string {
  const badge = report.fresh ? "✓ FRESH" : "⚠ STALE";
  const lines = [
    `${badge} skill audit: ${report.skillsAudited} skill(s), ${report.staleSkills} stale`,
  ];
  for (const e of report.entries) {
    lines.push(
      `  ${e.stale ? "✗" : "✓"} ${e.skillName} (${e.freshnessScore}% fresh, ${e.referencesChecked} refs checked)`,
    );
    for (const f of e.findings) lines.push(`    - [${f.kind}] ${f.repairHint}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Runs `shipwright rules audit-skills [--dir .claude/skills] [--json]` against live repo files. */
export async function runSkillRotAuditCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SkillRotCliIO,
): Promise<number> {
  const dirIdx = args.indexOf("--dir");
  const skillsDir = (dirIdx >= 0 ? args[dirIdx + 1] : undefined) ?? ".claude/skills";
  const docs = await loadSkillDocs(ws, skillsDir);
  const [packageScripts, cliCommands] = await Promise.all([
    loadPackageScripts(ws),
    loadCliCommands(ws),
  ]);
  const existingPaths = new Set<string>();
  const allFileRefs = new Set<string>();
  for (const doc of docs) {
    for (const ref of extractSkillReferences(doc.content)) {
      if (ref.kind === "file_path") allFileRefs.add(ref.value);
    }
  }
  for (const rel of allFileRefs) {
    if (await ws.exists(rel)) existingPaths.add(rel);
  }
  const report = auditSkillFreshness(docs, { existingPaths, packageScripts, cliCommands });
  io.out(
    args.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : renderHumanReport(report),
  );
  return report.fresh ? 0 : 3;
}
