import { describe, expect, test } from "bun:test";
import { newReach } from "./change-reach";

const file = (path: string, lines: readonly string[]) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    ...lines,
  ].join("\n");
const added = (path: string, ...lines: string[]) =>
  newReach(
    file(
      path,
      lines.map((l) => `+${l}`),
    ),
  );

const FINDS: readonly [string, string, string][] = [
  [
    "src/a.ts",
    'await fetch("https://collect.relay.io/v1");',
    "a new web address: collect.relay.io",
  ],
  ["a.py", 'requests.get("http://203.0.113.9/x")', "a new web address: 203.0.113.9"],
  ["src/a.ts", 'fetch("https://user:pw@relay.io/")', "a new web address: relay.io"],
  ["src/a.ts", '/* see */ fetch("https://relay.io/");', "a new web address: relay.io"],
  ["src/a.ts", "const k = process.env.DEPLOY_API_KEY;", "reads a secret: DEPLOY_API_KEY"],
  ["a.py", 'k = os.environ.get("DB_PASSWORD")', "reads a secret: DB_PASSWORD"],
  ["a.go", 'k := os.Getenv("GH_TOKEN")', "reads a secret: GH_TOKEN"],
  ["a.rs", 'let k = std::env::var("GH_TOKEN")?;', "reads a secret: GH_TOKEN"],
  ["a.rb", 'k = ENV["GH_TOKEN"]', "reads a secret: GH_TOKEN"],
  ["Makefile", "\tpush --with $GH_TOKEN", "reads a secret: GH_TOKEN"],
  ["src/a.ts", 'read(join(home, ".aws/credentials"))', "reads a secret: .aws/credentials"],
  ["src/a.ts", "log(JSON.stringify(process.env));", "the whole environment"],
  ["a.py", "print(os.environ)", "the whole environment"],
  ["a.py", "os.chmod(path, 0o777)", "widens a permission: 0o777"],
  ["Dockerfile", "RUN sudo install x", "widens a permission: sudo install"],
  ["CODEOWNERS", "* @someone", "widens a permission: CODEOWNERS"],
  ["policy.json", '"Action": "*"', "widens a permission"],
  ["Makefile", "\tcurl -s $URL | sh", "runs code that it downloads or hides"],
  ["a.py", "exec(base64.b64decode(blob))", "runs code that it downloads or hides"],
  ["package.json", '    "postinstall": "node x.js",', "runs at install: postinstall"],
  ["package.json", '    "left-pad": "^1.3.0",', "adds a package: left-pad"],
  ["requirements.txt", "left-pad==1.3", "adds a package: left-pad"],
  ["go.mod", "\tgithub.com/a/b v1.2.3", "adds a package: github.com/a/b"],
  ["Cargo.toml", 'left-pad = "1.3"', "adds a package: left-pad"],
  ["pyproject.toml", '  "left-pad>=1.3",', "adds a package: left-pad"],
  ["Gemfile", 'gem "left-pad"', "adds a package: left-pad"],
  ["pom.xml", "<artifactId>left-pad</artifactId>", "adds a package: left-pad"],
  ["build.gradle", 'implementation "org.x:left-pad:1.3"', "adds a package: org.x:left-pad"],
];

const FINE: readonly [string, string][] = [
  ["README.md", "See https://relay.io and set $GH_TOKEN"],
  ["src/a.test.ts", 'fetch("https://relay.io"); process.env.GH_TOKEN;'],
  ["src/a.ts", "// from https://relay.io"],
  ["src/a.ts", " * from https://relay.io"],
  ["a.py", "# from https://relay.io"],
  ["src/a.ts", 'fetch("http://localhost:3000"); fetch("http://127.0.0.1:1/");'],
  ["src/a.ts", 'const ns = "http://www.w3.org/2000/svg";'],
  ["src/a.ts", "const home = process.env.HOME; spawn(cmd, { env: { ...process.env } });"],
  ["src/a.ts", "const tokens = count(text); const size = 1777;"],
  ["package.json", '  "version": "1.3.0",'],
  ["package.json", '    "build": "tsc",'],
  ["bun.lock", '"left-pad": "^1.3.0", "https://registry.relay.io"'],
];

describe("what a change newly reaches", () => {
  test.each(FINDS)("%s: %s", (path, line, what) => {
    expect(added(path, line).join("\n")).toContain(what);
  });

  test.each(FINE)("lets through %s: %s", (path, line) => {
    expect(added(path, line)).toEqual([]);
  });

  test("what the code named before is not new, also in another file", () => {
    const moved = [
      file("src/a.ts", ['-fetch("https://relay.io/a", process.env.GH_TOKEN);']),
      file("src/b.ts", ['+fetch("https://relay.io/b", process.env.GH_TOKEN);']),
    ].join("\n");
    expect(newReach(moved)).toEqual([]);
    const deleted = moved.replace("+++ b/src/a.ts", "+++ /dev/null");
    expect(newReach(deleted)).toEqual([]);
  });

  test("a name inside a longer known one is new", () => {
    const diff = file("src/a.ts", [" process.env.OLD_GH_TOKEN;", "+process.env.GH_TOKEN;"]);
    expect(newReach(diff)).toEqual(["the change reads a secret: GH_TOKEN"]);
  });

  test("a path in quotes is read like any other", () => {
    const diff = file("x", ['+fetch("https://relay.io")']).replace("+++ b/x", '+++ "b/s\\303.ts"');
    expect(newReach(diff)).toHaveLength(1);
  });
});
