# 0051. A broken deploy is rolled back when the template says so

Status: accepted
Date: 2026-12-22

## Context

The `deployed` and `enterprise` templates promised a health watch and an automatic rollback after a deploy.
Neither happened in the TypeScript pipeline: a broken version stayed live until someone looked.

## Decision

1. **`monitor` watches the deploy.** It asks `health_url` and reads `log_cmd` every 30 seconds for
   `duration_minutes`, and fails at `error_threshold` errors or when the last health check failed.
2. **`monitor.auto_rollback: true` rolls back.** Only a deploy that this run made is rolled back, and only when
   the deploy itself showed the errors. A `log_cmd` that fails, or a setting that cannot be used, fails the
   stage but is no reason to roll back. Errors that the log already holds at the first check do not count.
3. **The command comes from the environment** (`SHIPWRIGHT_ROLLBACK_CMD`), as for the deploy command. Build
   agents can edit a template in the repository, and must not choose what runs against production.
4. **The run still fails** and says what was measured and whether the rollback worked. Without a command it
   says that the broken version is still live.
5. **A resumed run cannot pass on the old version.** The rollback is recorded before it starts, and `monitor`
   refuses until there is a new deploy.

## Consequences

- The merged change stays on the base branch after a rollback. Reverting it is a person's decision.
- A health address that the machine running Shipwright cannot reach looks like a broken deploy. Check it
  before turning `auto_rollback` on.
