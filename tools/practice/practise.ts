/**
 * Practice on changes that were merged already (ADR-0102): one is undone, an agent does it again, and the tests
 * that came with it judge. A lesson is kept only when it turned a failure into a pass, and when trying again
 * without it failed too. Pure: who plays, and what it costs, comes from outside.
 */
export interface Exercise {
  /** The merged change. */
  readonly sha: string;
  /** What its author wrote about it: all that the agent is told. */
  readonly task: string;
  /** Its tests, which the agent never sees. */
  readonly tests: readonly string[];
  /** The lines that it adds outside its tests, to catch a lesson that is only the answer. */
  readonly answer: readonly string[];
}

export interface Attempt {
  readonly solved: boolean;
  readonly costUsd: number;
  /** What the hidden tests printed, for the one who writes the lesson. */
  readonly output: string;
}

export interface Player {
  /** `told` is what the agent knows beforehand, such as a lesson. */
  attempt(exercise: Exercise, told: string | null): Promise<Attempt>;
  /** One sentence that would have helped, also in other tasks of this repository. */
  reflect(exercise: Exercise, failed: Attempt): Promise<{ lesson: string; costUsd: number }>;
}

export type Outcome =
  | "solved without help"
  | "no usable lesson"
  | "the lesson did not help"
  | "it was luck"
  | "lesson kept";

export interface Practised {
  readonly sha: string;
  readonly outcome: Outcome;
  readonly lesson: string;
}

export interface Session {
  readonly results: readonly Practised[];
  readonly costUsd: number;
  /** Exercises that the budget left no room for. */
  readonly left: number;
}

const LONGEST = 300;
/** A shorter line, such as `return None`, says nothing about where it came from. */
const TELLING = 16;

const squeezed = (text: string): string => text.replace(/\s+/g, "");

/** Why a lesson is not even tried: it is empty, too long for a rule, or it hands over the answer. */
export function lessonProblem(lesson: string, answer: readonly string[]): string | null {
  if (!lesson.trim()) return "empty";
  if (lesson.length > LONGEST) return "too long for a rule";
  const text = squeezed(lesson);
  const told = answer.map(squeezed).some((line) => line.length >= TELLING && text.includes(line));
  return told ? "it repeats the change itself" : null;
}

/** Spends from one budget, and starts nothing that could go over it. */
class Purse {
  spent = 0;
  constructor(
    private readonly budgetUsd: number,
    private readonly dearestUsd: number,
  ) {}
  /** An exercise asks the agent up to four times. */
  hasRoom(): boolean {
    return this.spent + 4 * this.dearestUsd <= this.budgetUsd;
  }
  pay<T extends { readonly costUsd: number }>(done: T): T {
    this.spent += done.costUsd;
    return done;
  }
}

async function practiseOne(
  exercise: Exercise,
  player: Player,
  screen: (text: string) => string | null,
  purse: Purse,
): Promise<Practised> {
  const ended = (outcome: Outcome, lesson = ""): Practised => ({
    sha: exercise.sha,
    outcome,
    lesson,
  });
  const first = purse.pay(await player.attempt(exercise, null));
  if (first.solved) return ended("solved without help");
  const lesson = screen(purse.pay(await player.reflect(exercise, first)).lesson) ?? "";
  if (lessonProblem(lesson, exercise.answer)) return ended("no usable lesson", lesson);
  if (!purse.pay(await player.attempt(exercise, lesson)).solved) {
    return ended("the lesson did not help", lesson);
  }
  const again = purse.pay(await player.attempt(exercise, null));
  return ended(again.solved ? "it was luck" : "lesson kept", lesson);
}

/** Goes through the exercises until the budget has no room for another one. `dearestUsd` caps one call. */
export async function practise(
  exercises: readonly Exercise[],
  player: Player,
  screen: (text: string) => string | null,
  budget: { readonly usd: number; readonly dearestUsd: number },
): Promise<Session> {
  const purse = new Purse(budget.usd, budget.dearestUsd);
  const results: Practised[] = [];
  for (const exercise of exercises) {
    if (!purse.hasRoom()) break;
    results.push(await practiseOne(exercise, player, screen, purse));
  }
  return { results, costUsd: purse.spent, left: exercises.length - results.length };
}
