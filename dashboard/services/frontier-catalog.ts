/** The shape of the catalog of versions. Types only. */
export interface FrontierEngine {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly detail: string;
  /** Where it comes from or belongs; which of these a version uses is up to its catalog entry. */
  readonly paperRef?: string;
  readonly sourceTrack?: string;
  readonly domain?: string;
  readonly layer?: string;
  readonly pillar?: string;
}

export interface FrontierVersion {
  /** As in the address, for example "v13". */
  readonly version: string;
  /** Fixed facts that the answer repeats, such as the ADR. */
  readonly facts: Readonly<Record<string, string | number>>;
  /** Counters in the version's telemetry file. A version without them keeps no telemetry. */
  readonly counters?: readonly string[];
  readonly engines: readonly FrontierEngine[];
}
