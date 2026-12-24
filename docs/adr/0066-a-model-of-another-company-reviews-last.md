# 0066. A model of another company reviews last

Status: accepted
Date: 2026-12-24

## Context

Claude writes each change and Claude reviews it, so what it does not see while building it may also miss
while reviewing. The docs said that Shipwright refused such a review unless
`SHIPWRIGHT_ALLOW_CORRELATED_REVIEW=1`. Nothing did: the function that decided it had no caller, and the
switch was read by nothing else.

The code that talks to other providers also had faults. A provider that took over was sent the first
provider's model name. A task that had to change files could move to a provider without tools, which would
answer that it was done. The model list named models that their makers have retired.

## Decision

1. With `SHIPWRIGHT_MULTI_MODEL=1` and another company's key or a local model server, that company's strongest
   model, or `SHIPWRIGHT_REVIEW_MODEL`, reviews each change after Claude's reviewers approve it.
2. It gets the same text as they do and no tools, so it is told not to block on what it cannot see. What it
   blocks goes back to the build like any other review.
3. **No verdict is no approval** (ADR-0059): it is asked again, and then the stage fails without a new build.
   With `SHIPWRIGHT_ALLOW_CORRELATED_REVIEW=1` the run warns and goes on.
4. It never falls back to Claude, because a second Claude review under another name would be a false claim.
5. With Claude alone nothing is refused and nothing changes.
6. Only a call without tools may move to another provider.

## Consequences

- The change and its description leave for that company. This happens only after both settings are made.
- Each review round costs one more call, which counts against the run's limit and the daily budget. A model
  without a listed price is counted at its company's highest price, and the daily budget counts a local
  model's tokens at Claude Sonnet's price.
- The list of models and prices in `model-router.ts` is kept by hand and is as of its date.
