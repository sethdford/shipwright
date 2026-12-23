# 0060. The router sizes the team of an issue that nobody sized

Status: accepted
Date: 2026-12-23

## Context

The pipeline picks its team from the issue's labels and a complexity number. Nothing sets that number, so every issue
without a telling label was "5, medium": the same agents and the same models for a one-line fix and for a rewrite. The
compute router (ADR-0014) scored each of them, and its answer was only logged.

Its score does tell issues apart. On 63 of this repository's issues that a merged pull request closed, the change to
code outside tests and docs had this size:

| Router says | Issues | Median lines | Quarter to three quarters |
| --- | --- | --- | --- |
| small | 38 | 118 | 19 to 489 |
| medium | 23 | 479 | 266 to 2554 |

One group is an exception. 30 of the 38 "small" issues had no kind, no size label and no easy word. They scored low
only because nothing was known about them, and their median was 169 lines. The eight bugs had a median of 14.

## Decision

`SHIPWRIGHT_ROUTE_MODE` gets a third value, `size`, and it is the default:

- The router's tier picks the team: which agents work on the issue, with which models and effort.
- The budget and the number of attempts stay what they are without the router. An issue without a telling label keeps
  its $12 limit, whatever its size. No run may spend more because of the router. The owner chose this limit.
- A person's word comes first: a label, a complexity, `--agents`, `--model`, or a model that the template names.
- A low score makes the team smaller only if something in the issue speaks for it: a kind, a size label or an easy
  word. Otherwise the issue stays medium.
- Every issue still gets the independent review, with the same reviewer model as before.
- A large team has to be more than a name. The team plan listed a test specialist that never worked. It now reviews,
  before the independent reviewer, whether the tests would notice a wrong change, and it can send the change back.

`shadow` only logs, as before, and so does a value that nobody knows. `apply` also takes over attempts and budget.

## Consequences

- A bug with nothing hard in it is built by Sonnet instead of Opus. If the agent runs out of turns or budget, the next
  run of that issue gets a tier more (ADR-0014).
- A large issue gets one more reviewer within the same $12, so it may reach the limit sooner. It then waits for a
  person (ADR-0050). The same goes for issues that a label or `--agents 3` made large before, within their own budget.
- `intake.json` says why the router chose the size (`route_reasons`) and whether the run used it (`route_applied`).
- The numbers above are about size, not about success. The routing log now collects outcomes of routed runs, and
  `shipwright route stats` reports them.
