import type { FactPorts, FactStore, TestKnowledge } from "../contexts/platform";
import { FakeEnv, type Script } from "./fake-env-ports";

/** An in-memory repository whose commands are scripted, for tests of what is proven about it. */
export function factsWorld(
  files: Readonly<Record<string, string>>,
  script: Script = {},
  more: Partial<TestKnowledge> = {},
) {
  const f = new FakeEnv();
  for (const [path, text] of Object.entries(files)) {
    f.tree("/p").set(path, text);
    f.committed.set(path, text);
  }
  f.script = {
    "git rev-parse HEAD": { stdout: `${"a".repeat(40)}\n` },
    "git ls-files -z": (cwd) => ({ stdout: [...f.tree(cwd).keys()].join("\0") }),
    ...script,
  };
  const saved: string[] = [];
  const store: FactStore = {
    latest: async () => saved.at(-1) ?? null,
    save: async (_root, facts) => void saved.push(JSON.stringify(facts)),
    begin: async () => true,
  };
  const tests: TestKnowledge = {
    testCommand: async () => "",
    failedTests: (output) => [...output.matchAll(/^FAILED (\S+)/gm)].map((m) => m[1] ?? ""),
    oneFile: () => null,
    ...more,
  };
  const ports: FactPorts = { env: f.ports(), tests, store };
  return { f, ports, saved };
}
