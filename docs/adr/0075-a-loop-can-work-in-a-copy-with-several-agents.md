# 0075. A loop can work in a copy, with several agents

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0011](0011-patch-handoff-trust-boundary.md), [ADR-0073](0073-subtasks-are-built-side-by-side-and-then-as-one.md)

## Context

`shipwright loop` took `--agents`, `--roles` and `--worktree` and did nothing with them since its port to TypeScript,
while the guides showed `loop "Refactor the API layer" --agents 3`. The bash version gave every agent the same goal in
a worktree of its own and let them merge into each other's branches; two agents that solve the same thing collide.

The loop also ran no tests at all when nobody named a test command, although the docs said that it finds one.

## Decision

1. **`--agents N` divides the goal, it does not repeat it.** Claude cuts the goal into parts for up to N agents, with
   what each part needs. `--roles` says what to divide by. Claude may also answer that one agent is faster.
2. **The parts are built as the subtasks of an issue are (ADR-0073)**, with the same code: in waves of clones, landing
   one after the other, and then one loop for the whole goal that every part has to work in.
3. **All of it happens in a copy, and the accepted work crosses into the person's folder once, as a judged patch
   (ADR-0011).** `--worktree` is the same with one agent. A commit that the person made meanwhile stays under it.
4. **Nothing is lost or left out in silence.** The loop refuses to start on changes that are not committed, and keeps
   the copy when its work did not land.
5. **The loop uses the project's own test command** when nobody names one, and warns when there is none.

## Consequences

- `--max-cost` holds for all agents together: each part gets an equal share, and one share stays for the last loop.
- A result over the limits of ADR-0011 (60 files, 3000 lines) or on a protected path does not land; the copy stays.
- `--local`, `--quality-gates` and `--max-restarts` are accepted for older scripts. The gates are always on.
- The factory scenario `loop-agents` proves it with real git, sandbox and processes.
