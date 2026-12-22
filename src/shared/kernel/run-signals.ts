/** What the pipeline and the daemon tell each other about one run, through the durability ports. */

/** Journal event with what the finished stages learned, such as `prUrl`. */
export const PIPELINE_FACTS_EVENT = "pipeline.facts";

/**
 * Sent next to a stage's approval, so that a daemon knows to start the waiting run again. Whoever
 * takes it starts the run: the daemon, or a person who types `pipeline resume`.
 */
export const goOnSignal = (stage: string): string => `go-on:${stage}`;
