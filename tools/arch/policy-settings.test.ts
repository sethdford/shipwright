import { expect, test } from "bun:test";
import { z } from "zod";
import policy from "../../config/policy.json";
import schema from "../../config/policy.schema.json";

/** Settings that nothing reads yet. A person decides whether to connect or remove them; never add one. */
const UNREAD = [
  "mergePolicy.*.requireDocsDriftCheck",
  "mergePolicy.*.requiredEvidence",
  "mergePolicy.*.requiredReviewers",
];
/** What a JSON file says about itself. */
const ABOUT = ["$schema", "description", "version"];
const READERS = /policy\.json|EvidencePolicy|EvidenceCollectorSpec/;

interface Node {
  readonly properties?: Readonly<Record<string, Node>>;
  readonly additionalProperties?: unknown;
  readonly items?: Node;
}

/** The dotted path of every setting that the schema allows, `*` for a name that the user picks. */
function settingsOf(node: Node, path = ""): string[] {
  const under = (name: string, child: Node) => settingsOf(child, path ? `${path}.${name}` : name);
  const named = Object.entries(node.properties ?? {}).flatMap(([name, child]) =>
    under(name, child),
  );
  const extra = node.additionalProperties;
  const free = extra && typeof extra === "object" ? under("*", extra as Node) : [];
  const listed = node.items ? settingsOf(node.items, path) : [];
  const all = [...named, ...free, ...listed];
  return all.length > 0 ? all : [path];
}

async function readerTexts(): Promise<string[]> {
  const places = ["src/**/*.ts", ".github/workflows/*.yml", "scripts/**/*.sh"];
  const found = places.flatMap((p) => [...new Bun.Glob(p).scanSync({ dot: true })]);
  const files = found.filter((file) => !/[.-]test\.(ts|sh)$/.test(file));
  const texts = await Promise.all(files.map((file) => Bun.file(file).text()));
  return texts.filter((text) => READERS.test(text));
}

/** A reader names every part of the path: `.sweep.stuck_threshold_hours`, or `policy.collectors` and `spec.url`. */
function isRead(path: string, texts: readonly string[]): boolean {
  const [section = "", ...rest] = path.split(".");
  const leaf = rest.at(-1);
  const has = (name: string) => texts.some((text) => new RegExp(`\\.${name}\\b`).test(text));
  if (section === "riskTierRules")
    return has(section) && texts.some((t) => t.includes(`"${leaf}"`));
  return has(section) && (leaf === undefined || leaf === "*" || has(leaf));
}

test("config/policy.json matches its schema", () => {
  const { $schema: _, ...rules } = schema;
  const checked = z
    .fromJSONSchema(rules as Parameters<typeof z.fromJSONSchema>[0])
    .safeParse(policy);
  expect(checked.error?.issues ?? []).toEqual([]);
});

test("the schema refuses a setting that it does not list", () => {
  const { $schema: _, ...rules } = schema;
  const parser = z.fromJSONSchema(rules as Parameters<typeof z.fromJSONSchema>[0]);
  expect(parser.safeParse({ ...policy, daemon: {} }).success).toBe(false);
});

test("some code reads every setting in config/policy.json", async () => {
  const texts = await readerTexts();
  const unread = settingsOf(schema as Node).filter((p) => !ABOUT.includes(p) && !isRead(p, texts));
  expect(unread.sort()).toEqual(UNREAD);
});

test("a setting that no code names counts as unread", () => {
  const texts = ["jq -r '.sweep.stuck_threshold_hours // 4' config/policy.json"];
  expect(isRead("sweep.stuck_threshold_hours", texts)).toBe(true);
  expect(isRead("sweep.cron_minutes", texts)).toBe(false);
  expect(isRead("daemon.stuck_threshold_hours", texts)).toBe(false);
});

test("every script that an evidence command starts exists", async () => {
  const commands = policy.evidence.collectors.flatMap((c) => ("command" in c ? [c.command] : []));
  const scripts = commands.flatMap((command) => command?.match(/scripts\/\S+/g) ?? []);
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) expect(await Bun.file(script).exists()).toBe(true);
});
