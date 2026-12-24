import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { RunCost, SplitIssue } from "./domain/split";

type Answer<T> = Promise<Result<T, AdapterError>>;

/** GitHub as `decompose split` and `decompose advance` use it (ADR-0064). Writes are fenced (F10). */
export interface SplitPort {
  issue(number: number): Answer<SplitIssue>;
  /** Every issue with the label, open or closed. A list that may be cut short is an error. */
  labelled(label: string): Answer<readonly SplitIssue[]>;
  /** The pipeline runs that the bot announced on an issue. */
  announcedRuns(issue: number): Answer<readonly string[]>;
  /** The recorded run ends and pauses, oldest first. */
  runCosts(): Promise<readonly RunCost[]>;
  /** The intake gate: null when automation may file these titles, or why not. */
  refusedByIntake(titles: readonly string[]): Answer<string | null>;
  ensureLabels(): Answer<void>;
  createIssue(title: string, body: string, labels: readonly string[]): Answer<number>;
  relabel(issue: number, add: readonly string[], remove: readonly string[]): Answer<void>;
  comment(issue: number, body: string): Answer<void>;
  close(issue: number, comment: string): Answer<void>;
}
