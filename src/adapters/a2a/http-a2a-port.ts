/** HTTP/SSE A2A v1.0 client adapter implementing A2AClientPort (F5). */
import type {
  A2ACardView,
  A2AClientPort,
  A2ARequestParams,
  A2AStreamFrame,
  A2ATaskRef,
} from "../../contexts/integrations";
import type { Result } from "../../shared/kernel/result";
import { askA2ATask, discoverA2AAgentCard, sendA2ATask, streamA2ATask } from "./http-a2a-client";

export class HttpA2APort implements A2AClientPort {
  /** `token` goes to the agent that is called (`SHIPWRIGHT_A2A_TOKEN`). */
  constructor(private readonly call: { fetchImpl?: typeof fetch; token?: string } = {}) {}

  discover(origin: string, allowLoopback: boolean): Promise<Result<A2ACardView, string>> {
    return discoverA2AAgentCard(origin, { allowLoopback, ...this.call });
  }

  send(params: A2ARequestParams): Promise<Result<Record<string, unknown>, string>> {
    return sendA2ATask({ ...params, ...this.call });
  }

  ask(
    method: "tasks/get" | "tasks/cancel",
    task: A2ATaskRef,
  ): Promise<Result<Record<string, unknown>, string>> {
    return askA2ATask(method, { ...task, ...this.call });
  }

  stream(
    params: A2ARequestParams,
    onFrame: (frame: A2AStreamFrame) => void,
  ): Promise<Result<readonly A2AStreamFrame[], string>> {
    return streamA2ATask({ ...params, ...this.call }, onFrame);
  }
}
