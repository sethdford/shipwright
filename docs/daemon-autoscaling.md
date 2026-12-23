# Daemon auto-scaling and fleet worker pool

_Moved from the maintainer's global ~/.claude/CLAUDE.md on 2026-10-13 so it loads only when relevant._

## Auto-Scaling (Daemon)

The daemon can dynamically adjust worker count based on system resources:

```json
{
  "auto_scale": true,
  "auto_scale_interval": 5,
  "max_workers": 8,
  "min_workers": 1,
  "worker_mem_gb": 4,
  "estimated_cost_per_job_usd": 5.0
}
```

Scaling factors (takes the minimum):
- **CPU**: 75% of cores (e.g., 8-core → max 6 workers)
- **Memory**: available GB / `worker_mem_gb`
- **Budget**: remaining daily budget / `estimated_cost_per_job_usd`
- **Queue**: current demand (active + queued issues)

## Fleet Worker Pool

Distribute a total worker budget across repos proportionally to demand:

```json
{
  "worker_pool": {
    "enabled": true,
    "total_workers": 12,
    "rebalance_interval_seconds": 120
  }
}
```

When enabled, the fleet rebalancer runs in the background and redistributes workers every N seconds. Repos with more queued issues get more workers. Each repo always gets at least 1 worker.

## Daemon Configuration

Generate with `shipwright daemon init`, then edit `.claude/daemon-config.json`:

| Field | Default | Purpose |
|-------|---------|---------|
| `max_parallel` | `2` | Static worker limit (overridden by auto_scale) |
| `auto_scale` | `false` | Enable resource-aware dynamic scaling |
| `max_workers` | `8` | Ceiling for auto-scaler |
| `min_workers` | `1` | Floor for auto-scaler |
| `self_optimize` | `false` | Auto-tune based on DORA metrics |
| `auto_template` | `false` | Pick pipeline template by issue complexity |
| `max_retries` | `2` | Retry failed pipelines with escalation |
| `usage_limit_max_resumes` | `20` | Claude usage-limit pauses to resume from before the daemon stops (`stopped_usage_limit`) |
| `priority_lane` | `false` | Reserve a slot for urgent/hotfix issues |

## Claude usage limit

When a pipeline ends with Claude's session/usage limit (for example `5-hour limit reached – resets 3pm (UTC)`),
the daemon enters `paused_usage_limit` and starts no new job. It makes no probe call: it waits until the reset
time in the message, or, when the message has no reset time it can read (or no time zone), for a backoff of 60
poll intervals, kept between 15 minutes and 5 hours. Then it takes new issues again from the queue. The run
that hit the limit counts as one retry against `max_retries`. Runs that end on the same limit during the pause
count as the same hit. After more than `usage_limit_max_resumes` hits the daemon enters `stopped_usage_limit`
and schedules nothing until it is restarted. Rate limits (HTTP 429), credit exhaustion and context limits do not
pause the daemon.

`shipwright daemon status` shows the state, the resume time, hits against `usage_limit_max_resumes` and the
Claude message. The daemon records `daemon.usage_limit.paused`, `daemon.usage_limit.resumed` and
`daemon.usage_limit.stopped` events in its journal, and the dashboard shows them.
