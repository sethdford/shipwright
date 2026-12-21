/**
 * Pure F1 Repo2Skill-Evo — Silent Skill-Rot Detector & Freshness Auditor (arXiv:2608.21964).
 *
 * Parses repository skills (`SKILL.md` / runbooks), extracts concrete referenced file paths,
 * `bun run <script>` invocations, and `shipwright <cmd>` commands, verifies them against live
 * repository truth, and flags silently drifted skills with surgical repair hints.
 */

export interface SkillDocument {
  readonly path: string;
  readonly name: string;
  readonly content: string;
}

export type SkillReferenceKind = "file_path" | "npm_script" | "cli_command";

export interface SkillReference {
  readonly kind: SkillReferenceKind;
  readonly value: string;
  readonly line: number;
}

export interface SkillRotFinding {
  readonly skillPath: string;
  readonly skillName: string;
  readonly kind: "missing_file" | "unknown_script" | "unknown_command";
  readonly reference: string;
  readonly line: number;
  readonly repairHint: string;
}

export interface SkillAuditEntry {
  readonly skillPath: string;
  readonly skillName: string;
  readonly freshnessScore: number;
  readonly stale: boolean;
  readonly referencesChecked: number;
  readonly findings: readonly SkillRotFinding[];
}

export interface SkillRotReport {
  readonly fresh: boolean;
  readonly skillsAudited: number;
  readonly staleSkills: number;
  readonly entries: readonly SkillAuditEntry[];
}

export interface RepoTruthSnapshot {
  readonly existingPaths: ReadonlySet<string>;
  readonly packageScripts: ReadonlySet<string>;
  readonly cliCommands: ReadonlySet<string>;
}

const BACKTICK_RE = /`([^`\n]+)`/g;
const CONCRETE_PATH_RE =
  /^(?:src|scripts|docs|tools|dashboard|config|\.claude|\.github)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+$/;
const SCRIPT_PATH_EXACT_RE = /^scripts\/sw$/;
const BUN_RUN_RE = /\bbun\s+run\s+([A-Za-z0-9:_-]+)/g;
const SW_CMD_RE = /\bshipwright\s+([a-z][a-z0-9-]*)\b/g;
const IGNORE_SW_ARGS = new Set(["help", "version", "--help", "--version", "command"]);

/** Parses skill name from YAML frontmatter `name:` or falls back to path basename. */
export function parseSkillName(path: string, content: string): string {
  const m = /^name:\s*([A-Za-z0-9_.-]+)/m.exec(content);
  if (m?.[1]) return m[1];
  const parts = path.split("/");
  return parts[parts.length - 2] ?? path;
}

function collectLineRefs(line: string, ln: number, out: SkillReference[]): void {
  for (const m of line.matchAll(BACKTICK_RE)) {
    const token = (m[1] ?? "").trim();
    if (!token || token.includes("<") || token.includes(">") || token.includes("*")) continue;
    if (CONCRETE_PATH_RE.test(token) || SCRIPT_PATH_EXACT_RE.test(token)) {
      out.push({ kind: "file_path", value: token, line: ln });
    }
  }
  for (const m of line.matchAll(BUN_RUN_RE)) {
    if (m[1]) out.push({ kind: "npm_script", value: m[1], line: ln });
  }
  for (const m of line.matchAll(SW_CMD_RE)) {
    const cmd = m[1];
    if (cmd && !IGNORE_SW_ARGS.has(cmd)) out.push({ kind: "cli_command", value: cmd, line: ln });
  }
}

/** Extracts concrete file paths, `bun run` scripts, and `shipwright` commands from a skill document. */
export function extractSkillReferences(content: string): readonly SkillReference[] {
  const out: SkillReference[] = [];
  const seen = new Set<string>();
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const batch: SkillReference[] = [];
    collectLineRefs(lines[i] ?? "", i + 1, batch);
    for (const ref of batch) {
      const key = `${ref.kind}:${ref.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

function makeFinding(
  skill: SkillDocument,
  ref: SkillReference,
  kind: SkillRotFinding["kind"],
  reference: string,
  hint: string,
): SkillRotFinding {
  return {
    skillPath: skill.path,
    skillName: skill.name,
    kind,
    reference,
    line: ref.line,
    repairHint: `${hint} (${skill.path}:${ref.line}).`,
  };
}

function checkReference(
  skill: SkillDocument,
  ref: SkillReference,
  truth: RepoTruthSnapshot,
): SkillRotFinding | null {
  if (ref.kind === "file_path" && !truth.existingPaths.has(ref.value)) {
    return makeFinding(skill, ref, "missing_file", ref.value, `Path "${ref.value}" missing`);
  }
  if (
    ref.kind === "npm_script" &&
    truth.packageScripts.size > 0 &&
    !truth.packageScripts.has(ref.value)
  ) {
    return makeFinding(
      skill,
      ref,
      "unknown_script",
      `bun run ${ref.value}`,
      `Unknown script "${ref.value}"`,
    );
  }
  if (
    ref.kind === "cli_command" &&
    truth.cliCommands.size > 0 &&
    !truth.cliCommands.has(ref.value)
  ) {
    return makeFinding(
      skill,
      ref,
      "unknown_command",
      `shipwright ${ref.value}`,
      `Unknown CLI "${ref.value}"`,
    );
  }
  return null;
}

/** Audits repository skills against live repo truth and returns freshness scores + surgical repair hints. */
export function auditSkillFreshness(
  skills: readonly SkillDocument[],
  truth: RepoTruthSnapshot,
): SkillRotReport {
  const entries: SkillAuditEntry[] = [];
  for (const skill of skills) {
    const refs = extractSkillReferences(skill.content);
    const findings: SkillRotFinding[] = [];
    for (const ref of refs) {
      const hit = checkReference(skill, ref, truth);
      if (hit) findings.push(hit);
    }
    const freshnessScore =
      refs.length === 0
        ? 100
        : Math.max(0, Math.round(((refs.length - findings.length) / refs.length) * 100));
    entries.push({
      skillPath: skill.path,
      skillName: skill.name,
      freshnessScore,
      stale: findings.length > 0,
      referencesChecked: refs.length,
      findings,
    });
  }
  const staleSkills = entries.filter((e) => e.stale).length;
  return {
    fresh: staleSkills === 0,
    skillsAudited: entries.length,
    staleSkills,
    entries,
  };
}
