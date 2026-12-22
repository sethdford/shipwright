/** What the tour types: one line of a person, how it ends, and what it must say. */
export interface Stop {
  /**
   * One element per argument; a string is split at its spaces. `<name>` stands for what an earlier
   * stop of the group matched with a group `(?<name>...)` in its `says`.
   */
  readonly argv: string | readonly string[];
  readonly says: RegExp;
  /** The exit code; 0 when left out. */
  readonly code?: number;
  /** A program this stop can't do without. CI has them all. */
  readonly needs?: "z3" | "cargo" | "lean" | "tmux";
  readonly env?: Readonly<Record<string, string>>;
}

/** A computer that differs from the usual one, on which GitHub and tmux do not answer. */
export interface Setting {
  /** A GitHub with two issues and an open pull request. */
  readonly github?: boolean;
  /** A tmux server of its own, with a session. */
  readonly tmux?: boolean;
}

export const words = ({ argv }: Stop): readonly string[] =>
  typeof argv === "string" ? argv.split(" ") : argv;

/** Puts what earlier stops found into the words of this one. */
export const fill = (argv: readonly string[], found: Readonly<Record<string, string>>) =>
  argv.map((word) => word.replace(/<(\w+)>/g, (all, name: string) => found[name] ?? all));
