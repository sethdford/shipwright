/** Port interface for `shipwright context` (context gathering engine). */
import type { ContextFilePreview, ContextMemorySnapshot } from "./domain/context-engine";

export interface ContextEnginePort {
  readonly nowIso: () => string;
  readonly bundlePath: () => string;
  readonly fetchIssueGoal: (issueNumber: string) => Promise<string>;
  readonly readLegacyGuide: () => string | null;
  readonly readFileHotspots: () => string;
  readonly readRecentPrs: () => Promise<string>;
  readonly readMemorySnapshot: () => Promise<ContextMemorySnapshot | null>;
  readonly findFilePreviews: (keywords: readonly string[]) => readonly ContextFilePreview[];
  readonly readArchitectureDecisions: () => string;
  readonly writeBundle: (markdown: string) => string;
  readonly readBundle: () => string | null;
  readonly clearBundle: () => boolean;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
