import { describe, expect, test } from "bun:test";
import { mayHaveEffects } from "./change-effects";

const change = (path: string, ...lines: string[]): string =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1,9 +1,9 @@", ...lines]
    .join("\n")
    .concat("\n");
const inTs = (...lines: string[]): boolean => mayHaveEffects(change("src/a.ts", ...lines));

/** The change that Shipwright made for #9205 (PR 9215), shortened: it counts the errors in a log. */
const READS_A_LOG = [
  change("docs/reference/dependency-graph.md", "+  adapters_observability --> learning"),
  change("src/adapters/observability/fs-vitals-errors.test.ts", "+  writeFileSync(file, raw);"),
  `diff --git a/src/adapters/observability/fs-vitals-store.ts b/src/adapters/observability/fs-vitals-store.ts
--- a/src/adapters/observability/fs-vitals-store.ts
+++ b/src/adapters/observability/fs-vitals-store.ts
@@ -11,6 +11,7 @@ export class FsVitalsStore implements VitalsStore {
 import { homedir } from "node:os";
+import { normalizeErrorLine } from "../../contexts/learning";
@@ -39,2 +40,9 @@ export class FsVitalsStore implements VitalsStore {
+/** One entry of the post-tool-use hook's log. */
+function errorSignature(line: string): string {
+  const entry = JSON.parse(line) as { type?: string; error?: string };
+  return \`\${entry.type}:\${normalizeErrorLine(entry.error ?? "")}\`;
+}
 export class FsVitalsStore implements VitalsStore {
-      const sigs = new Set<string>();
-      for (const line of lines) sigs.add(JSON.parse(line).signature);
-      return { total: lines.length, unique: sigs.size };
+      return { total: lines.length, unique: new Set(lines.map(errorSignature)).size };
`,
].join("");

describe("mayHaveEffects", () => {
  test("is no for a change that only reads and counts", () => {
    expect(mayHaveEffects(READS_A_LOG)).toBe(false);
    expect(inTs(" function allowed(a: number) {", "-  return true;", "+  return a > 1;")).toBe(
      false,
    );
  });

  test.each([
    ["+  await fs.writeFile(path, text);"],
    ["+  await db.query(`INSERT INTO payments VALUES (1)`);"],
    ["+  await client.charges.create({ amount });"],
    ["+  return fetch(url, { method: 'POST' });"],
    ["+  return withRetries(3, call);"],
    ["+  await $`git tag v1`;"],
    ["+  cache.set(key, value);"],
    ["+  setBalance(next);"],
    ["+  storeReceipt(receipt);"],
    ["+  this.total += amount;"],
    ["+  this.#count++;"],
    ["+  deleteUser,"],
  ])("is yes for %s", (line) => {
    expect(inTs(line)).toBe(true);
  });

  test("counts code around a changed line, and a guard that was taken away", () => {
    expect(inTs("-  if (ready)", "+  if (ready || late)", "     sendInvoice(order);")).toBe(true);
    expect(inTs("-  if (seenBefore(id)) return;")).toBe(true);
    expect(inTs("-  if (done.has(idempotencyKey)) return;")).toBe(true);
  });

  test("comments and imports do nothing, but hide nothing either", () => {
    expect(
      inTs("+// write it", "+/** Sends it. */", "+ * retry", '+import { send } from "x";'),
    ).toBe(false);
    expect(inTs("+/* safe */ send(x);")).toBe(true);
    expect(inTs("+*/ send(x);")).toBe(true);
    expect(inTs('+import x from "x"; send(x);')).toBe(true);
    expect(inTs('+import("./send");')).toBe(true);
    expect(inTs("+  #send() {}")).toBe(true);
  });

  test("reads shell redirects in scripts and workflows only", () => {
    expect(mayHaveEffects(change("run.sh", '+echo "$x" >> "$log"'))).toBe(true);
    expect(mayHaveEffects(change(".github/workflows/a.yml", "+  run: echo hi > out.txt"))).toBe(
      true,
    );
    expect(inTs("+  return a > b;")).toBe(false);
  });

  test("is yes when a file can't be read from the diff", () => {
    expect(mayHaveEffects("")).toBe(true);
    expect(mayHaveEffects("+const a = 1;")).toBe(true);
    const binary = "diff --git a/a.wasm b/a.wasm\nBinary files a/a.wasm and b/a.wasm differ\n";
    expect(mayHaveEffects(binary)).toBe(true);
    expect(mayHaveEffects(READS_A_LOG + binary)).toBe(true);
  });

  test("a write in one file counts among files that only read", () => {
    expect(mayHaveEffects(READS_A_LOG + change("src/b.ts", "+  publish(event);"))).toBe(true);
  });
});
