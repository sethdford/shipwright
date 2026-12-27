/**
 * An engineer that already knows the fix: it writes one acceptance test and applies the upstream
 * patch. A rehearsal with it costs nothing, and whatever goes wrong is Shipwright's own fault.
 */
import { roleOf } from "../engineer";
import type { ModelCall, ModelTurn } from "../model-server";
import type { ForeignCase } from "./cases";
import { goldPatch } from "./project";

export interface Acceptance {
  readonly path: string;
  readonly test: string;
  /** What an engineer types to run it in the agent's sandbox. */
  readonly run: string;
  /** How to run one test file, for a project where Shipwright cannot tell by itself. */
  readonly runOne?: readonly string[];
}

const OLD_9236 = `import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitPipelineOps } from "./git-pipeline-ops";

test("AC-1: ruff formats a Python repository", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ac-"));
  writeFileSync(join(dir, "pyproject.toml"), "[tool.ruff]\\n");
  const ops = new GitPipelineOps(new BunProcessRunner(), {});
  expect(await ops.detectFormatCmd(dir)).toBe("ruff format .");
});`;

const ACCEPTANCE: Readonly<Record<string, Acceptance>> = {
  "attrs-names": {
    path: "tests/test_acceptance_names.py",
    run: "env PYTHONPATH=src .venv/bin/python -m pytest -q tests/test_acceptance_names.py",
    test: `import attrs
import pytest


def test_ac_1_bad_name():
    """AC-1"""
    with pytest.raises(attrs.exceptions.IllegalFieldNameError):
        attrs.make_class("C", ["first-name"])`,
  },
  "express-etag": {
    path: "test/acceptance.etag.js",
    run: "npx mocha --require test/support/env test/acceptance.etag.js",
    test: `var express = require('../')
var request = require('supertest')

describe('AC-1', function () {
  it('AC-1 keeps the ETag with Transfer-Encoding', function (done) {
    var app = express()
    app.use(function (_, res) {
      res.set('Transfer-Encoding', 'chunked').send('hello')
    })
    request(app).get('/').expect('ETag', /.+/).expect(200, done)
  })
})`,
  },
  "fd-types": {
    path: "tests/acceptance_types.rs",
    run: "cargo test --test acceptance_types",
    test: `use std::process::Command;

#[cfg(unix)]
#[test]
// AC-1
fn ac_1_symlinks_stay() {
    let dir = std::env::temp_dir().join(format!("fd-ac-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink("nowhere", dir.join("broken")).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_fd"))
        .args(["--type", "empty", "--type", "symlink"])
        .current_dir(&dir)
        .output()
        .unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "broken");
}`,
  },
  "cli-suggest": {
    path: "acceptance_suggest_test.go",
    run: "go test -run TestAC1 .",
    test: `package cli

import (
	"context"
	"io"
	"strings"
	"testing"
)

// AC-1
func TestAC1SuggestInSubcommands(t *testing.T) {
	cmd := &Command{Name: "app", Suggest: true, Writer: io.Discard, ErrWriter: io.Discard,
		Commands: []*Command{{Name: "remote", Commands: []*Command{{Name: "add"}}}}}
	err := cmd.Run(context.Background(), []string{"app", "remote", "ad"})
	if err == nil || !strings.Contains(err.Error(), "Did you mean") {
		t.Fatalf("expected a suggestion, got %v", err)
	}
}`,
  },
  "issue-9236": {
    path: "src/adapters/delivery/format-acceptance.test.ts",
    run: "bun test src/adapters/delivery/format-acceptance.test.ts",
    runOne: ["bun", "test", "{file}"],
    test: OLD_9236,
  },
};

const fence = (label: string, body: string) => `\`\`\`${label}\n${body}\n\`\`\``;

/** Everything that the engineer knows about a fix before it starts. */
export interface KnownFix {
  readonly title: string;
  readonly patch: string;
  readonly acceptance: Acceptance;
}

function acceptance({ title, acceptance: known }: KnownFix): string {
  const manifest = {
    criteria: [{ id: "AC-1", text: title }],
    tests: [{ path: known.path, criteria: ["AC-1"] }],
    ...(known.runOne ? { run: known.runOne } : {}),
  };
  return [
    fence("acceptance.json", JSON.stringify(manifest)),
    fence(known.path, `${known.test}\n`),
  ].join("\n");
}

/** What it types in the build: the fix, a run of the tests, a commit of the files the fix names. */
export function buildSteps({ title, patch, acceptance: { run } }: KnownFix): readonly string[] {
  const files = [...patch.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)].map((m) => `'${m[1]}'`);
  return [
    `git apply --whitespace=nowarn <<'GOLD_PATCH'\n${patch.replace(/\n+$/, "")}\nGOLD_PATCH`,
    `${run} > .git/tried.log 2>&1; echo "tests ended with $?"; tail -15 .git/tried.log`,
    `git add ${files.join(" ")} && git commit -q -m "fix: ${title.replaceAll(/["$`]/g, "")}"`,
  ];
}

const PLAN = `# Plan

## Task Checklist
- [ ] Make the change and test it

## Definition of Done
- [ ] The issue's examples work
`;

export function rehearse(c: ForeignCase): (call: ModelCall) => ModelTurn {
  const known = ACCEPTANCE[c.name];
  if (!known) throw new Error(`${c.name} has no acceptance test to rehearse with`);
  return knowsTheFix({ title: c.title, patch: goldPatch(c), acceptance: known });
}

export function knowsTheFix(fix: KnownFix): (call: ModelCall) => ModelTurn {
  const steps = buildSteps(fix);
  const tokens = { input: 4000, output: 400 };
  const say = (text: string): ModelTurn => ({ text, tokens });
  const verdict = { approved: true, summary: "read it", checksRun: ["tests"], defects: [] };
  return (call) => {
    switch (roleOf(call.prompt)) {
      case "acceptance":
        return say(acceptance(fix));
      case "plan":
      case "design":
        return say(PLAN);
      case "second look":
        return say("Every test can be passed.\nTESTS: FAIR");
      case "review":
        return say("The change does what the issue asks.\n\nVERDICT: APPROVE");
      case "attack":
        return say(fence("json", JSON.stringify({ tests: [] })));
      case "confirm":
        return say("TEST: VALID");
      case "critic":
        return say(`PROBE_VERDICT_JSON: ${JSON.stringify(verdict)}`);
      case "build": {
        if (call.prompt.includes("nothing in the repository has changed"))
          return say("ALREADY_DONE: the fix is on the branch");
        const tried = call.results.at(-1) ?? "";
        if (/^tests ended with [1-9]/m.test(tried))
          return say(`The tests do not run in the agent's sandbox:\n${tried}`);
        const next = steps[call.results.length];
        return next ? { bash: next, tokens } : say("Done. LOOP_COMPLETE");
      }
      default:
        return say("Nothing to add.");
    }
  };
}
