/** A person lets several agents build one goal in their folder, and commits something meanwhile. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./dashboard";
import { failuresIn } from "./hidden-tests";
import { GOAL, PARTS } from "./parallel-build";
import type { Rule } from "./rules";
import type { World } from "./world";

const NOTE = "a note of the person";
const SOON_MS = 60_000;

function git(w: World, ...args: string[]): string {
  const id = ["-c", "user.name=Person", "-c", "user.email=person@example.com"];
  return Bun.spawnSync(["git", ...id, ...args], { cwd: w.work })
    .stdout.toString()
    .trim();
}

function commitSomething(w: World): void {
  writeFileSync(join(w.work, "NOTES.md"), `${NOTE}\n`);
  git(w, "add", "NOTES.md");
  git(w, "commit", "-qm", NOTE);
}

export async function loopWithAgents(w: World): Promise<readonly string[]> {
  const child = w.shipwright("loop", GOAL.body, "--agents", "2", "--test-cmd", "bun test");
  let out = "";
  const heard = (async () => {
    const text = new TextDecoder();
    for await (const chunk of child.stdout) out += text.decode(chunk, { stream: true });
  })();
  const wrong = new Response(child.stderr).text();
  const building = await until(() => out.includes("Building 3 subtasks"), SOON_MS);
  if (building) commitSomething(w);
  const code = await child.exited;
  await heard;
  const said = `loop --agents ended with ${code}:\n${out}${await wrong}`;
  const wanted = ["Building 3 subtasks in 2 waves", "3 of 3 subtasks landed", "✓ Landed in"];
  const missing = wanted.filter((text) => !out.includes(text));
  if (code !== 0 || missing.length > 0) return [`not said: ${missing.join(", ")}`, said];
  const log = git(w, "log", "-2", "--format=%s").split("\n");
  if (log[1] !== NOTE) return [`the last two commits are ${log.join(" and ")}`, said];
  if (git(w, "status", "--porcelain") !== "") return ["the folder has changes left", said];
  const failed = failuresIn(w, w.work, PARTS);
  return failed ? [`the folder fails the hidden tests:\n${failed.slice(-800)}`] : [];
}

/** The loop is for a person's own folder: it opens nothing on GitHub. */
export const nothingOnGitHub: Rule = ({ pulls }) =>
  pulls.length === 0 ? [] : ["the loop opened a pull request"];
