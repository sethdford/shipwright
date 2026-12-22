import type { ProcessRunner } from "../../shared/kernel/ports";
import type { AgentEnv } from "./agent-sdk-runner";

const FALLBACK = { name: "shipwright", email: "shipwright@users.noreply.github.com" } as const;

/**
 * Who the agent commits as. The sandbox hides ~/.gitconfig, so without this `git commit` fails with
 * "Author identity unknown". Git is asked here, outside the sandbox.
 */
export async function gitIdentityEnv(
  runner: ProcessRunner,
  env: AgentEnv,
  cwd: string | undefined,
): Promise<Readonly<Record<string, string>>> {
  const read = async (key: "name" | "email"): Promise<string> => {
    const argv = ["git", "config", "--get", `user.${key}`];
    const res = await runner
      .run({ argv, env, timeoutMs: 5_000, ...(cwd ? { cwd } : {}) })
      .catch(() => null);
    return (res?.exitCode === 0 && res.stdout.trim()) || FALLBACK[key];
  };
  const [name, email] = await Promise.all([read("name"), read("email")]);
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
}
