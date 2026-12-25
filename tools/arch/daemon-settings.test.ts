import { expect, test } from "bun:test";
import { DEFAULT_DAEMON_CONFIG } from "../../src/contexts/orchestration/domain/daemon-config";

/** Settings that nothing reads yet. A person decides whether to connect or remove them; never add one. */
const UNREAD = [
  "dashboardUrl",
  "health.checkpointEnabled",
  "health.heartbeatTimeoutS",
  "org",
  "repoFilter",
  "watchMode",
];
/** Where a setting is only parsed or given its default. */
const PARSER = /domain\/daemon-config(-schema)?\.ts$/;

function settingsOf(node: object, path = ""): string[] {
  return Object.entries(node).flatMap(([name, value]) => {
    const under = path ? `${path}.${name}` : name;
    const group = value !== null && typeof value === "object" && !Array.isArray(value);
    return group && name !== "templateMap" ? settingsOf(value, under) : [under];
  });
}

async function readers(): Promise<string> {
  const files = [...new Bun.Glob("src/contexts/orchestration/**/*.ts").scanSync()];
  const used = files.filter((f) => !f.endsWith(".test.ts") && !PARSER.test(f));
  return (await Promise.all(used.map((f) => Bun.file(f).text()))).join("\n");
}

test("the daemon does something with each of its settings", async () => {
  const text = await readers();
  const named = (path: string) => new RegExp(`[.{,]\\s*${path.split(".").at(-1)}\\b`).test(text);
  const unread = settingsOf(DEFAULT_DAEMON_CONFIG).filter((path) => !named(path));
  expect(unread.sort()).toEqual(UNREAD);
});
