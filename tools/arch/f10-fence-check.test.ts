import { describe, expect, test } from "bun:test";
import { checkF10Source, scan } from "./f10-fence-check";

describe("F10 fence & write-boundary checker", () => {
  test("passes on the real repository", async () => {
    expect(await scan()).toEqual([]);
  });

  test("rejects any GitHub/integration writer port method missing FenceToken or IdempotencyKey", () => {
    const bad = `
      export interface GithubWriter {
        ensureIncident(key: IdempotencyKey, report: IncidentReport): Promise<void>;
      }
    `;
    const errs = checkF10Source("src/contexts/integrations/ports.ts", bad);
    expect(errs.length).toBe(2);
    expect(errs[0]).toContain("parameter 1 must be a non-optional FenceToken");
    expect(errs[1]).toContain("parameter 2 must be a non-optional IdempotencyKey");
  });

  test("rejects optional FenceToken on a writer port", () => {
    const bad = `
      export interface DeliveryGithubWriter {
        pushBranch(fence: FenceToken | undefined, key: IdempotencyKey): Promise<void>;
      }
    `;
    const errs = checkF10Source("src/contexts/delivery/pipeline-ports.ts", bad);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("non-optional FenceToken");
  });

  test("rejects concrete GitHub writer with optional SideEffects or unfenced public method", () => {
    const bad = `
      export class GhGithubWriter implements GithubWriter {
        constructor(private readonly runner: ProcessRunner, private readonly sideEffects?: SideEffects) {}
        async createIssue(fence: FenceToken, key: IdempotencyKey) {
          return this.runner.run({ argv: ["gh", "issue", "create"] });
        }
      }
    `;
    const errs = checkF10Source("src/adapters/github/gh-github-writer.ts", bad);
    expect(errs).toHaveLength(2);
    expect(errs[0]).toContain("non-optional SideEffects");
    expect(errs[1]).toContain("runFencedWrite");
  });

  test("accepts concrete GitHub writer with required SideEffects and fenced methods", () => {
    const good = `
      export class GhGithubWriter implements GithubWriter {
        constructor(private readonly runner: ProcessRunner, private readonly sideEffects: SideEffects) {}
        async ensureIncident(fence: FenceToken, key: IdempotencyKey) {
          return h.runFencedWrite(this.sideEffects, fence, key, h.cachedIncident, async () => this.act());
        }
        private act() { return null; }
      }
    `;
    expect(checkF10Source("src/adapters/github/gh-github-writer.ts", good)).toEqual([]);
  });

  test("rejects durability run-scoped writes missing FenceToken", () => {
    const bad = `
      export interface RunJournal {
        append(event: unknown): Promise<void>;
      }
    `;
    const errs = checkF10Source("src/shared/kernel/durability.ts", bad);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("RunJournal.append");
  });

  test("rejects git push and api.github.com fetch writes outside audited adapters", () => {
    const badPush = `const argv = ["git", "-C", dir, "push", "origin", "main"];`;
    expect(checkF10Source("src/adapters/git/rogue.ts", badPush)).toHaveLength(1);
    expect(checkF10Source("src/adapters/github/gh-writer-helpers.ts", badPush)).toEqual([]);

    const badFetch = `await fetch("https://api.github.com/repos/o/r/issues", { method: "POST" });`;
    expect(checkF10Source("src/adapters/github/rogue.ts", badFetch)).toHaveLength(1);
    expect(checkF10Source("src/adapters/github/github-app-token.ts", badFetch)).toEqual([]);
  });
});
