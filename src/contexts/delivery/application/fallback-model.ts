import type { AgentRunner } from "../../../shared/kernel/ports";

/** Whether both name the same model, as an alias or in full: Claude Code refuses such a pair. */
const same = (a: string, b: string): boolean => a.includes(b) || b.includes(a);

/** The same ports, whose agent moves to `model` while its own model is busy or unavailable. */
export function withFallbackModel<P extends { readonly agent: AgentRunner }>(
  ports: P,
  model: string,
): P {
  if (!model) return ports;
  const { agent } = ports;
  const extra = (own: string) => (same(own, model) ? {} : { fallbackModel: model });
  return {
    ...ports,
    agent: {
      decide: (request) => agent.decide({ ...request, ...extra(request.model) }),
      runTask: (spec) => agent.runTask({ ...spec, ...extra(spec.model) }),
    },
  };
}
