import { describe, expect, test } from "bun:test";
import { err } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const REJECTED = (branch: string) =>
  `To https://github.com/o/r.git\n ! [rejected]          HEAD -> ${branch} (non-fast-forward)\nerror: failed to push some refs`;

function mustParse(args: readonly string[]) {
  const r = parsePipelineArgs(args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

async function runWithPushError(message: string) {
  const env = makePipelinePorts();
  const branches: string[] = [];
  const ports = {
    ...env.ports,
    githubWriter: {
      ...env.ports.githubWriter,
      pushBranch: async (_f: unknown, _k: unknown, _dir: string, branch: string) => {
        branches.push(branch);
        return err({ kind: "failed" as const, message });
      },
    },
  };
  const out: string[] = [];
  const res = await runPipelineCommand(
    mustParse(["start", "--goal", "Add JWT", "--skip-gates", "--self-heal", "0"]),
    ports as never,
    (l) => out.push(l),
  );
  return { res, branches, text: out.join("\n"), prs: env.prCreated.length };
}

describe("pr stage: rejected push", () => {
  test("AC-1: a non-fast-forward push stops with one line that says what a person must do", async () => {
    const { res, branches, text, prs } = await runWithPushError(REJECTED("feat/x"));
    expect(res.ok && res.value.status).toBe("failed");
    expect(prs).toBe(0);
    const branch = branches[0] ?? "";
    expect(branch).not.toBe("");
    const line = text.split("\n").find((l) => l.includes(`git push origin --delete ${branch}`));
    expect(line).toBeDefined();
    expect(line).toContain("origin");
    expect(line).toContain(branch);
  });

  test("AC-1: a 'fetch first' rejection gets the same actionable line", async () => {
    const msg = " ! [rejected]        HEAD -> feat/y (fetch first)\nerror: failed to push";
    const { branches, text } = await runWithPushError(msg);
    const branch = branches[0] ?? "";
    expect(branch).not.toBe("");
    expect(text).toContain(`git push origin --delete ${branch}`);
  });

  test("AC-2: other push failures keep git's own message and get no delete advice", async () => {
    const auth = "remote: Permission denied (403)\nfatal: unable to access";
    const { res, text } = await runWithPushError(auth);
    expect(res.ok && res.value.status).toBe("failed");
    expect(text).toContain("Permission denied (403)");
    expect(text).not.toContain("git push origin --delete");
  });
});
