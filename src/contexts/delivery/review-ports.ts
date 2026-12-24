import type { AgentRunner } from "../../shared/kernel/ports";

/** A model of another company than the builder's, which reads the change from the text alone. */
export interface SecondReviewer {
  readonly agent: AgentRunner;
  readonly model: string;
  /** Without its verdict there is no approval. */
  readonly required: boolean;
}
