# 0082. A fleet shares its workers by what waits

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0079](0079-daemons-of-several-repositories-share-a-store.md)

## Context

The guide promises a worker pool: one number of workers for all repositories of a fleet, more of them where more issues
wait. A bash program in the background did it, by rewriting the settings of each daemon. It went away with the other old
bash scripts, so `worker_pool` was read and then ignored, and every daemon kept its own `max_parallel`.

## Decision

1. **Each daemon works out its own share**, every `rebalance_interval_seconds`, from the store that all daemons write to
   (ADR-0079). No other program has to run, and none can die unnoticed.
2. **The rule is a pure function** (`poolShare`). Every repository gets one worker. Each further one goes to the repository
   with the most work for each worker it has. Workers that nobody needs are spread evenly, for what comes next.
3. **Running jobs keep their place.** A daemon counts what still runs elsewhere before it starts more, so a smaller share
   takes effect as jobs end. No job is stopped for it.
4. **`fleet start` writes the pool into `fleet-state.json`**, and the daemons read it there. It ends with the fleet.
5. **The share replaces `max_parallel`.** A daemon with `auto_scale` takes the smaller of its share and what the machine
   and the budget allow. The priority lane keeps its own slots.
6. **The fleet tells its repositories apart.** Two folders of one name get the folder above in their name. A tmux session
   is always asked for by its whole name: tmux otherwise takes `api` for `api-gateway`, and stopped the wrong daemon.
7. **`fleet stop` ends each daemon as `daemon stop` does**, so that its jobs end and its issues are free again.

## Consequences

- With more repositories than workers, each still gets one. The number then is the number of repositories.
- Two daemons that look at the same moment can go over the number by a job until the next look.
- The factory scenario `fleet-pool` runs it with three workers, two issues in one repository and one in the other.
