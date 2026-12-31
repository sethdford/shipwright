# 0100. Only a command that ran is a fact about a repository

Status: accepted
Date: 2026-12-31
Extends: [ADR-0020](0020-agent-built-environments.md), [ADR-0010](0010-repository-lessons-and-governance-pack.md)

## Context

In a repository that Shipwright did not know, `shipwright prep` read a few files and wrote down commands that
nobody had run. A Maven project was told to use `make test`, and prep then gave itself 100 of 100 points, because
the files it had written were there. Every later run read that guide. Published studies agree on what helps an agent
in unfamiliar code: a setup that works and the exact commands. Overviews that a model writes do not help.

## Decision

1. **A claim is tried before it is told.** Commands come from the project's own files, its CI and its guides. Each
   is only a claim. Shipwright sets the last commit up in a clean clone (0020) and runs them there, without
   credentials, in the write jail where the computer has one. Only a known tool written as plain words is run, never
   a shell line, and nothing that rewrites files or publishes.
2. **What ran is written down as it ended.** A test suite counts when it passes, or when it names the tests that
   fail without any change. It runs twice, so a test that fails only now and then is called that. The command for
   one test file is tried on a real file. What did not work is listed with the reason, and is told to nobody.
3. **A repository that cannot be set up says so.** Then there are no facts, and `prep` writes no files.
4. **A fact goes out of date by itself.** It names the files it rests on and what they held. When one changes, that
   fact is held back at once, and the others stay. Nobody is shown a fact with a warning on it.
5. **Runs use them.** A pipeline in a worktree of its own proves an unfamiliar repository before its first stage,
   with limits of 5 minutes for a command and 8 for all of them, and keeps the result in the run journal. Its test
   command is the proven one, unless a person gave another, and the agents are told what works and which tests fail
   already. A run never stops for want of facts. `SHIPWRIGHT_REPO_FACTS` switches this.
6. **A person can commit them.** `shipwright prep` writes `.shipwright/facts.json`. Runs read it from the base
   branch, so an agent cannot change what it is told. The project's own `AGENTS.md` is never touched.

## Consequences

- Trying it on three real projects found three things. The unlocked Python project attrs had no working setup, so
  a recipe for such projects was added. Copies of Python environments from the cache ran the code of the checkout they
  were built in, and now they are rewritten for their own. And 49 tests of fd 10.2 fail with today's Cargo, which a
  run would have blamed on its change.
- A fact is true for the computer that proved it. Facts that are committed on one computer can be wrong on another
  with other tools.
- Any change to `package.json` holds back the commands that come from it, also a change that has nothing to do
  with them. The next run then spends some minutes on trying them again.
- A project's own code runs on the operator's computer, as its tests always have.
- Nothing here shows that runs solve more. That takes a paid comparison, which is written down in
  `docs/benchmark/comparisons.md` and was not started.
