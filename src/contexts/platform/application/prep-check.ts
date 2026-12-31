import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { commandProblem, guideCommands, type ProjectFiles } from "../domain/project-commands";
import type { Known } from "../domain/repo-facts";
import { type PrepIO, readProject } from "./prep-project";

function gradeFor(score: number) {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 50) return "C";
  return "D";
}

/** Why a command in the guide does not count, or null when it was run and nothing it rests on changed. */
function notProven(command: string, files: ProjectFiles, known: Known | null): string | null {
  const problem = commandProblem(command, files);
  if (problem) return problem;
  if (known?.current.some((fact) => fact.command === command)) return null;
  const held = known?.held.find((h) => h.fact.command === command);
  if (held) return `${held.changed.join(", ")} changed since it was run`;
  const refused = known?.facts.refused.find((r) => r.command === command);
  return refused ? `it did not work: ${refused.why}` : "nobody ran it (`shipwright prep --force`)";
}

function guideProblems(guide: string, files: ProjectFiles, known: Known | null): readonly string[] {
  const wrong = guideCommands(guide).flatMap((command) => {
    const problem = notProven(command, files, known);
    return problem ? [`${command}: ${problem}`] : [];
  });
  return /^- Test: `/m.test(guide) ? wrong : [...wrong, "no test command is given"];
}

/** Grades the generated files. A command counts only when it ran here and is still what it was then. */
export async function checkPrep(
  root: string,
  ws: WorkspaceStore,
  io: PrepIO,
  known: Known | null,
): Promise<number> {
  const expected = [
    `${root}/.claude/CLAUDE.md`,
    `${root}/.claude/settings.json`,
    `${root}/.claude/DEFINITION-OF-DONE.md`,
    `${root}/.claude/hooks/post-edit-check.sh`,
  ];
  const missing: string[] = [];
  for (const path of expected) if (!(await ws.exists(path))) missing.push(`missing: ${path}`);
  const guide = await ws.readText(`${root}/.claude/CLAUDE.md`);
  const wrong = guide === null ? [] : guideProblems(guide, await readProject(root, ws), known);
  // A command that does not work costs a run as much as a missing file does.
  const checks = expected.length + (guide === null ? 0 : Math.max(1, guideCommands(guide).length));
  const problems = [...missing, ...wrong];
  const score = Math.round((Math.max(0, checks - problems.length) / checks) * 100);
  io.out(`Repository Prep Audit — Score: ${score}/100 (Grade ${gradeFor(score)})`);
  for (const problem of problems) io.out(`  ✗ ${problem}`);
  io.out(
    known
      ? `Commands last run on ${known.commit.slice(0, 10)}, ${known.facts.provenAt.slice(0, 10)}.`
      : "No command was run here yet, so none counts.",
  );
  return 0;
}
