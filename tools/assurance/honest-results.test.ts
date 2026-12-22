import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";

const CLI = resolve(import.meta.dir, "../../src/cli.ts");
// Each test starts the CLI several times; a loaded CI machine needs more than the default 5 s.
setDefaultTimeout(60_000);
let env: TestEnv;
let cwd: string;

beforeEach(() => {
  env = createTestEnv();
  cwd = join(env.home, "repo");
  ghStub = "exit 1";
  mkdirSync(join(env.home, ".shipwright"), { recursive: true });
  mkdirSync(cwd);
});
afterEach(() => env.cleanup());

let ghStub: string;
/** The real CLI in an empty directory; `gh` runs `ghStub`, by default no GitHub answer. */
function sw(...args: string[]) {
  const bin = join(env.home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${ghStub}\n`, { mode: 0o755 });
  const vars = [`HOME=${env.home}`, `SHIPWRIGHT_STATE_DIR=${env.stateDir}`];
  const stubFirst = 'PATH="$0:$PATH" exec "$@"';
  const r = Bun.spawnSync(["sh", "-c", stubFirst, bin, "env", ...vars, "bun", CLI, ...args], {
    cwd,
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}
const file = (name: string, text: string) => {
  writeFileSync(join(cwd, name), text);
  return join(cwd, name);
};

describe("verdicts come from the input", () => {
  test("a risk score for an issue comes from the issue's text, not from its number", () => {
    const risk = ["predict", "risk", "--issue", "7", "--json"];
    expect(sw(...risk)).toMatchObject({ code: 1, out: "" });
    ghStub = `echo '{"title":"Rewrite auth token storage","body":"database migration"}'`;
    expect(JSON.parse(sw(...risk).out)).toMatchObject({ level: "critical" });
    expect(sw("predict", "risk", "--issue", "x").code).toBe(2);
    expect(JSON.parse(sw("pm", "recommend", "7", "--json").out).analysis.issue).toBe("7");
  });

  test("an unreadable merge queue, incident or manifest is an error, not sample data", () => {
    const broken = file("broken.json", "{");
    for (const path of [broken, join(cwd, "missing.json")]) {
      expect(sw("merge-train", "plan", "--input", path)).toMatchObject({ code: 2, out: "" });
      expect(sw("merge-train", "verify-merkle", "--input", path)).toMatchObject({
        code: 2,
        out: "",
      });
      expect(sw("sre", "triage", "--input", path)).toMatchObject({ code: 2, out: "" });
      expect(sw("twin", "verify", "--manifest", path)).toMatchObject({ code: 1, out: "" });
    }
    expect(sw("merge-train", "plan", "--demo").code).toBe(0);
  });

  test("a new proof bundle proves nothing until it is filled in", () => {
    const bundle = join(cwd, "bundle.json");
    expect(sw("pcc", "init", "--out", bundle).code).toBe(0);
    const verified = sw("pcc", "verify", "--bundle", bundle, "--json");
    expect(verified.code).toBe(2);
    expect(JSON.parse(verified.out)).toMatchObject({ allowZeroHumanMerge: false });
  });

  test("the canary budget is not judged without costs", () => {
    const run = sw("canary", "dro", "--samples", "60,70,80", "--json");
    expect(JSON.parse(run.out).bats).toEqual({ decision: "NOT_RUN" });
    const costs = sw("canary", "dro", "--samples", "60,70,80", "--costs", "9,9,9", "--json");
    expect(JSON.parse(costs.out).bats.decision).toBe("DENY_TAIL_RISK");
  });

  test("boundary verify checks the target against the scope and says what it did not measure", () => {
    const flags = ["--egress-blocked", "true", "--zero-progress", "0", "--probes", "0"];
    const verify = (target: string) =>
      sw("boundary", "verify", ...flags, "--env-keys", "PATH", "--target", target, "--json");
    expect(verify("src/a.ts").code).toBe(0);
    expect(JSON.parse(verify("src/a.ts").out).notMeasured.length).toBeGreaterThan(0);
    expect(verify("/etc/passwd").code).toBe(2);
    expect(sw("boundary", "scope-check", "--kind", "exce", "--target", "src/a.ts").code).toBe(1);
  });

  test("no model votes means no approval", () => {
    expect(sw("guard", "bft", "--llm-reject", "1").code).toBe(2);
  });

  test("an envelope needs a change to measure", () => {
    const rates = ["--verifier-score", "95", "--fail-rate", "0.05"];
    expect(sw("guard", "envelope", ...rates).code).toBe(2);
    expect(sw("guard", "envelope", ...rates, "--files", "2", "--loc", "40").code).toBe(0);
  });
});

describe("no data is not a good score", () => {
  test("empty history gives no score, grade or band", () => {
    expect(sw("optimize", "quality-index")).toMatchObject({ code: 1 });
    expect(sw("vitals", "--score")).toMatchObject({ code: 1, out: "" });
    expect(sw("immune", "entropy")).toMatchObject({ code: 1, out: "" });
    expect(sw("immune", "scan")).toMatchObject({ code: 1, out: "" });
    expect(sw("dora", "show").out).not.toMatch(/Elite|High|Medium|Low/);
    expect(sw("retro", "summary").out).toContain("quality=no data");
    expect(sw("retro", "actions").out).not.toContain("Optimize slowest stage");
    expect(sw("strategic", "context").out).toContain("SUCCESS_RATE=unknown");
    expect(sw("recruit", "promote", "nobody").code).toBe(1);
  });

  test("a silent GitHub is an error, not an empty list", () => {
    expect(sw("deploy", "list", "acme", "app")).toMatchObject({ code: 1, out: "" });
    expect(sw("pm", "analyze", "42")).toMatchObject({ code: 1, out: "" });
    const text = JSON.parse(sw("pm", "analyze", "leaked auth token").out);
    expect(text.characteristics.is_security).toBe(true);
  });

  test("a scan that git could not run is an error, not a pass", () => {
    expect(sw("redteam", "scan")).toMatchObject({ code: 1, out: "" });
  });

  test("feedback reads what it is given", () => {
    expect(sw("feedback", "collect", "missing.log").code).toBe(1);
    expect(sw("feedback", "regressions", file("empty.json", "{}")).code).toBe(1);
    const spike = file("spike.json", '{"errors_detected": 9}');
    expect(JSON.parse(sw("feedback", "regressions", spike).out)).toMatchObject({ severity: "P1" });
    expect(sw("feedback", "outcomes", "x", "success", "deployed", "false").code).toBe(1);
    expect(sw("feedback", "outcomes", "7", "success", "deployed", "false").code).toBe(0);
    expect(sw("feedback", "health").out).toContain("Total: 1");
  });
});

describe('"done" means done', () => {
  const sql = (query: string) => {
    const db = join(env.home, ".shipwright", "shipwright.db");
    return Bun.spawnSync(["sqlite3", db, query]).stdout.toString().trim();
  };

  test("db export and import carry the rows, and cleanup deletes the old ones", () => {
    const backup = join(cwd, "it's a backup.db");
    expect(sw("db", "export", backup).code).toBe(1);
    expect(sw("db", "init").code).toBe(0);
    sql(
      `INSERT INTO events (type, ts) VALUES ('old', 1), ('new', ${Math.floor(Date.now() / 1000)})`,
    );
    expect(sw("db", "export", backup)).toMatchObject({ code: 0 });
    expect(sw("db", "cleanup", "30").out).toContain("Deleted 1 event(s)");
    expect(sql("SELECT type FROM events")).toBe("new");
    expect(sw("db", "import", file("not-a-db.txt", "hello")).code).toBe(1);
    expect(sw("db", "import", backup)).toMatchObject({ code: 0 });
    expect(sql("SELECT COUNT(*) FROM events")).toBe("2");
    expect(sw("db", "health").out).toContain("healthy");
  });

  test("a damaged database is not healthy", () => {
    writeFileSync(join(env.home, ".shipwright", "shipwright.db"), "x".repeat(8192));
    expect(sw("db", "health").code).toBe(1);
  });

  test("discovery clean deletes what is older than the limit", () => {
    const path = join(env.home, ".shipwright", "discoveries.jsonl");
    const now = Math.floor(Date.now() / 1000);
    const row = (id: string, ts_epoch: number) => JSON.stringify({ id, ts_epoch });
    writeFileSync(path, `${row("old", now - 90_000)}\n${row("new", now)}\n`);
    expect(sw("discovery", "clean").out).toContain("Cleaned 1 expired discoveries (1 active)");
    expect(readFileSync(path, "utf8")).toBe(`${row("new", now)}\n`);
  });

  test("init leaves a settings file it can't read, and the user's hooks, alone", () => {
    const claude = join(env.home, ".claude");
    mkdirSync(join(claude, "hooks"), { recursive: true });
    mkdirSync(join(env.home, ".tmux", "plugins", "tpm"), { recursive: true });
    const settings = join(claude, "settings.json");
    const hook = join(claude, "hooks", "session-start.sh");
    writeFileSync(settings, '{"model": "opus",');
    writeFileSync(hook, "echo mine\n");
    expect(sw("init").code).toBe(1);
    expect(readFileSync(settings, "utf8")).toBe('{"model": "opus",');
    writeFileSync(settings, '{"model": "opus"}');
    expect(sw("init").code).toBe(0);
    expect(JSON.parse(readFileSync(settings, "utf8")).model).toBe("opus");
    expect(readFileSync(hook, "utf8")).toBe("echo mine\n");
    const template = join(env.home, ".shipwright", "templates", "bug-fix.json");
    expect(existsSync(template)).toBe(true);
    expect(JSON.parse(readFileSync(template, "utf8")).agents.length).toBeGreaterThan(0);
  });
});
