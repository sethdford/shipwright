/** A task that another agent handed over, as every form of A2A is made from it. */

export interface A2ATaskArtifact {
  readonly name: string;
  readonly mimeType: string;
  readonly data: unknown;
}

export interface A2ATaskRecord {
  readonly id: string;
  readonly skill: string;
  readonly state: string;
  readonly message?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly inputText: string;
  readonly artifacts: readonly A2ATaskArtifact[];
}
