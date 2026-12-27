/**
 * Copies benchmark tasks and sets what docs/benchmark/public.md says about the machine: while a
 * contestant works, the network reaches the model and nothing else. Both contestants run these copies.
 *
 *   bun tools/benchmark/prepare-tasks.ts <dataset folder> <new folder> [--shard <n>/<of>] [host…]
 *
 * The issues are public and many are fixed by now, so an agent with a network could look up the answer.
 */
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** The model's API and the two addresses that renew a subscription's sign-in. */
const MODEL_HOSTS = ["api.anthropic.com", "platform.claude.com", "claude.ai"];

const Task = z.object({ agent: z.record(z.string(), z.unknown()) });

/** The task's settings with the network closed for the agent, and Go free to use the version it asks for. */
export function closeNetwork(toml: string, hosts: readonly string[]): string {
  const { agent } = Task.parse(Bun.TOML.parse(toml));
  if ("network_mode" in agent) throw new Error("the task already has a network rule for the agent");
  const rule = `network_mode = "allowlist"\nallowed_hosts = ${JSON.stringify(hosts)}\n`;
  return toml
    .replace(/^\[agent\]\n/m, (head) => head + rule)
    .replace(/^\[environment\.env\]\n/m, (head) => `${head}GOTOOLCHAIN = "auto"\n`);
}

/** Every `of`th name from the `n`th on: each part gets its share of every project. */
export function shardOf(names: readonly string[], shard: string): readonly string[] {
  const [, n, of] = /^(\d+)\/(\d+)$/.exec(shard)?.map(Number) ?? [];
  if (!n || !of || n > of) throw new Error(`a shard is like 1/8, and not ${shard}`);
  return [...names].sort().filter((_, i) => i % of === n - 1);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--shard");
  const shard = at < 0 ? "1/1" : (args.splice(at, 2)[1] ?? "");
  const [from, to, ...hosts] = args;
  if (!from || !to || existsSync(to)) {
    console.error(
      "Usage: bun tools/benchmark/prepare-tasks.ts <dataset> <new folder> [--shard n/of]",
    );
    process.exit(2);
  }
  const tasks = readdirSync(from).filter((name) => existsSync(join(from, name, "task.toml")));
  for (const name of shardOf(tasks, shard)) {
    cpSync(join(from, name), join(to, name), { recursive: true });
    const file = join(to, name, "task.toml");
    const closed = closeNetwork(readFileSync(file, "utf8"), hosts.length > 0 ? hosts : MODEL_HOSTS);
    writeFileSync(file, closed);
    console.log(name);
  }
}
