import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTwinGhRunner } from "./gh-runner";
import { GithubTwinPorts } from "./ports";
import { GithubTwinStore } from "./store";
import type { TwinOptions } from "./types";

export { createTwinGhRunner } from "./gh-runner";
export { GithubTwinPorts } from "./ports";
export { GithubTwinStore } from "./store";
export type {
  AddCheckRunInput,
  AddCommentInput,
  AddInlineInput,
  AddReviewInput,
  AddWorkflowRunInput,
  CreateIssueInput,
  CreatePullInput,
} from "./store-inputs";
export type {
  TwinCheckRun,
  TwinComment,
  TwinCommitStatus,
  TwinEvent,
  TwinInlineComment,
  TwinIssue,
  TwinLabel,
  TwinOptions,
  TwinPull,
  TwinPullAuthor,
  TwinPullCommit,
  TwinPullFile,
  TwinReview,
  TwinReviewState,
  TwinWorkflowRun,
} from "./types";

/**
 * Hermetic in-process GitHub digital twin (#8637).
 * Combines the stateful `store`, typed `ports` for every Shipwright GitHub interface,
 * and `ghRunner()` for driving real `Gh*` CLI adapters offline.
 */
export class GithubTwin {
  readonly store: GithubTwinStore;
  readonly ports: GithubTwinPorts;
  private readonly runner: ProcessRunner;

  constructor(opts: TwinOptions = {}) {
    this.store = new GithubTwinStore(opts);
    this.ports = new GithubTwinPorts(this.store);
    this.runner = createTwinGhRunner(this.store);
  }

  ghRunner(): ProcessRunner {
    return this.runner;
  }

  /**
   * Composes `ghRunner()` with a secondary `ProcessRunner` (for example `BunProcessRunner`
   * against a temp bare git remote) so `gh` calls stay offline in the twin while `git` runs locally.
   */
  compositeRunner(nonGhRunner: ProcessRunner): ProcessRunner {
    return {
      run: (req) => (req.argv[0] === "gh" ? this.runner.run(req) : nonGhRunner.run(req)),
    };
  }
}
