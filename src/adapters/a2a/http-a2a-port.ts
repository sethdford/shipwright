/** HTTP/SSE A2A v1.0 client adapter implementing A2AClientPort (F5). */
import type {
  A2ACardView,
  A2AClientPort,
  A2ARequestParams,
  A2AStreamFrame,
} from "../../contexts/integrations";
import type { Result } from "../../shared/kernel/result";
import { discoverA2AAgentCard, sendA2ATask, streamA2ATask } from "./http-a2a-client";

export class HttpA2APort implements A2AClientPort {
  constructor(private readonly fetchImpl?: typeof fetch) {}

  discover(origin: string, allowLoopback: boolean): Promise<Result<A2ACardView, string>> {
    return discoverA2AAgentCard(origin, { allowLoopback, fetchImpl: this.fetchImpl });
  }

  send(params: A2ARequestParams): Promise<Result<Record<string, unknown>, string>> {
    return sendA2ATask({ ...params, fetchImpl: this.fetchImpl });
  }

  stream(params: A2ARequestParams): Promise<Result<readonly A2AStreamFrame[], string>> {
    return streamA2ATask({ ...params, fetchImpl: this.fetchImpl });
  }
}
