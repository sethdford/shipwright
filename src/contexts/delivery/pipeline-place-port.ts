import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** A checkout made for one run, which the process has moved into. */
export interface OwnCheckout {
  readonly path: string;
  /** What was done about the project's packages there. */
  readonly packages: string;
  /** Leaves the checkout and deletes it. The run's branch stays. */
  readonly remove: () => Promise<Result<void, AdapterError>>;
}

/** Where a run of `shipwright pipeline` works. */
export interface PipelinePlacePort {
  /** Goes to another folder; what the run reads and writes from then on is there. */
  readonly enter: (dir: string) => Result<void, AdapterError>;
  /** Makes a checkout of the current commit and goes there. */
  readonly ownCheckout: (name: string) => Promise<Result<OwnCheckout, AdapterError>>;
  /** Runs `shipwright` with these words, also after this process has ended. */
  readonly inBackground: (
    args: readonly string[],
    logName: string,
  ) => Promise<{ readonly pid: number; readonly logPath: string }>;
}
