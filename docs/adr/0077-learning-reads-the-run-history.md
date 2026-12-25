# 0077. Learning reads the run history

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0048](0048-lessons-from-repaired-failures.md), [ADR-0060](0060-the-router-sizes-the-team.md)

## Context

The daemon chose templates by "recent quality" and "template weights", and its patrol reported "recurring failures".
Each came from a file of its own: `quality-scores.jsonl`, `optimization/template-weights.json` and
`memory/*/failures.json`. The bash version wrote them. Nothing wrote the first and the last any more, and the second
appeared only when a person ran `optimize tune`, so the daemon learned nothing. The docs promised a warning about slow
stages during a run; only a command by hand compared a time that a person typed with a baseline that a person kept.

## Decision

1. **What is learned is computed from the run history when it is needed.** There is no second file that can be missing
   or old. The pure rules are in `learning/domain/run-patterns.ts`.
2. **A run says in which repository it works.** `pipeline.started` carries `repo`, and only runs of the same repository
   count. Runs from before this change name none and count for each.
3. **Little data says nothing.** Five runs for quality and for the usual time of a stage, three of each template for a
   comparison, two issues for a failure that came back. Tries on one issue count once.
4. **A slow stage is told, and stops nothing.** Over twice the median of its last 20 good runs, and over a minute, the
   run prints a warning and writes `prediction.anomaly`.
5. **Metrics, patrol and log of the daemon read the same history** as every other view, so an event in both logs no
   longer counts twice.

## Consequences

- With `auto_template` on, the template of an issue can now change by itself: to `full` or `enterprise` after bad runs.
  Both wait for a person at some stages. `template_map` still goes first.
- `daemon logs` shows the journal, also with `--follow`. A log file of the old daemon shows only while the journal is
  empty.
- The factory scenario `learns` proves it with a real daemon: after three of five runs failed, the next issue gets `full`.
