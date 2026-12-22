/** What a team session is: its name, its template and the instructions for its lead. */

export interface TeamAgent {
  readonly name: string;
  readonly role: string;
  readonly focus: string;
}
export interface TeamTemplate {
  readonly name: string;
  readonly keywords: readonly string[];
  readonly agents: readonly TeamAgent[];
}

/** Names become file names and tmux window names, so they hold nothing with a meaning there. */
export const isSessionWord = (name: string): boolean => /^[A-Za-z0-9][\w-]{0,63}$/.test(name);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The template in `raw`, or null when it is not one: a team without agents is no team. */
export function parseTemplate(name: string, raw: string): TeamTemplate | null {
  try {
    const { keywords, agents } = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(agents)) return null;
    const team = agents.flatMap((a: Record<string, unknown> | null) =>
      text(a?.name) ? [{ name: text(a?.name), role: text(a?.role), focus: text(a?.focus) }] : [],
    );
    if (team.length === 0) return null;
    return { name, agents: team, keywords: Array.isArray(keywords) ? keywords.map(text) : [] };
  } catch {
    return null;
  }
}

/** The template with the most keywords among the words of the goal; the first one of equals. */
export function suggestTemplate(
  goal: string,
  templates: readonly TeamTemplate[],
): TeamTemplate | null {
  const words = new Set(goal.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const hits = (t: TeamTemplate) =>
    t.keywords.filter((k) => k !== "" && k.split(/\s+/).every((w) => words.has(w.toLowerCase())))
      .length;
  let best: TeamTemplate | null = null;
  for (const t of templates) if (hits(t) > (best ? hits(best) : 0)) best = t;
  return best;
}

export interface SessionPlan {
  readonly team: string;
  readonly goal: string;
  readonly template: TeamTemplate | null;
  readonly dir: string;
  /** Lessons from earlier runs, or "". */
  readonly memory: string;
}

function describe({ name, role, focus }: TeamAgent): string {
  const line = `- "${name}": ${role || "helps the team"}`;
  return focus ? `${line}. Focus on files: ${focus}` : line;
}

/** What Claude is told, or "" when nobody said what to do: then a person types first. */
export function leadPrompt({ team, goal, template, dir, memory }: SessionPlan): string {
  if (!goal && !template) return "";
  const parts = [
    goal ? `GOAL: ${goal}` : "",
    `You are the lead of the agent team "${team}". You are in: ${dir}`,
    template
      ? `Create the team, with one teammate for each of these:\n${template.agents.map(describe).join("\n")}`
      : "Decide how many teammates this goal needs and what each one does, and create the team.",
    [
      "Make a task for each teammate and assign it, then coordinate the work and watch the progress.",
      "Teammates work on different files, so that their changes don't collide.",
      ...(goal ? [] : ["Ask the person for the goal before you start any work."]),
    ].join("\n"),
    memory ? `Lessons from earlier runs:\n${memory}` : "",
    "Read CLAUDE.md (or .claude/CLAUDE.md) for the rules of this project before you change anything.",
  ];
  return parts.filter(Boolean).join("\n\n");
}
