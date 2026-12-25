import { endNotice, startNotice } from "../domain/pipeline-notice";
import type { PipelineStartOptions, PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

interface Told {
  readonly opts: Pick<PipelineStartOptions, "slackWebhook">;
  readonly ports: Pick<PipelinePorts, "notify">;
}

/** `--slack-webhook`: tells the channel of the person who started the run. */
async function tell({ opts, ports }: Told, text: string): Promise<void> {
  if (opts.slackWebhook) await ports.notify?.(opts.slackWebhook, text);
}

export const tellStart = (to: Told, state: PipelineState) => tell(to, startNotice(state));
export const tellEnd = (to: Told, state: PipelineState) => tell(to, endNotice(state));
