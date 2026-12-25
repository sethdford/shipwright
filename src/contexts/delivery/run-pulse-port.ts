/** Which run it is, and where it is. */
export interface RunPulse {
  readonly runId: string;
  readonly issue: string;
  readonly stage: string;
}

/** Tells the other commands and the dashboard that a run lives. */
export interface RunPulsePort {
  beat(run: RunPulse): Promise<void>;
  /** The run ended, or waits for a person. */
  end(runId: string): Promise<void>;
}
