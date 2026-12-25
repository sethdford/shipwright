import type { AdapterError, AgentRunner, WorkspaceStore } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { SplitIssue } from "./domain/split";

type Answer<T> = Promise<Result<T, AdapterError>>;

/** What `shipwright strategic` needs beside the repository's files and the run history. */
export interface StrategicPorts {
  readonly agent: Pick<AgentRunner, "decide">;
  /** The issues that earlier cycles filed, open or closed. */
  filed(): Answer<readonly SplitIssue[]>;
  openTitles(): Answer<readonly string[]>;
  /** The intake gate: null when automation may file this title, or why not. */
  refusedByIntake(title: string): Answer<string | null>;
  createIssue(title: string, body: string): Answer<number>;
  record(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

export type StrategicWorkspace = Pick<WorkspaceStore, "cwd" | "readText" | "run" | "runEvents">;
