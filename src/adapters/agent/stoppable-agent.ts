import type { AgentFailure, AgentRunner } from "../../shared/kernel/ports";
import { err, type Result } from "../../shared/kernel/result";
import { ZERO_USAGE } from "./agent-failure";

/** Once the command is told to stop, no agent call starts any more. */
export class AgentStop {
  private stopping = false;

  /** Named like the other handles that a signal reaches; the calls in flight are theirs to end. */
  killAll(): void {
    this.stopping = true;
  }

  get stopped(): boolean {
    return this.stopping;
  }
}

/** The one that the signal handler of this process throws. */
export const agentStop = new AgentStop();

/**
 * An agent whose calls end as `aborted` when the command is stopping. The end of a killed call looks
 * like any other failure, so its caller would ask again: a call that is paid for, that dies with the
 * process, and that no ledger ever sees.
 */
export function stoppableAgent(agent: AgentRunner, stop: AgentStop = agentStop): AgentRunner {
  const call = async <T>(run: () => Promise<Result<T, AgentFailure>>) => {
    const message = "the command is stopping";
    if (stop.stopped) return err<AgentFailure>({ kind: "aborted", message, usage: ZERO_USAGE });
    const r = await run();
    return r.ok || !stop.stopped ? r : err<AgentFailure>({ ...r.error, kind: "aborted" });
  };
  return {
    decide: (request) => call(() => agent.decide(request)),
    runTask: (spec) => call(() => agent.runTask(spec)),
  };
}
