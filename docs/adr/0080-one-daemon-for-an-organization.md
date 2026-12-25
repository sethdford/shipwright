# 0080. One daemon works for the repositories of an organization

Status: accepted
Date: 2026-12-25
Builds on: [ADR-0079](0079-daemons-of-several-repositories-share-a-store.md)

## Context

The docs promised `watch_mode: "org"`: one daemon for all repositories of a GitHub organization. No code read the setting,
so such a daemon watched only the folder it was started in. `fleet` is no replacement: it needs a list of checkouts, and
its limit counts per repository. Seth chose to build the organization mode.

## Decision

1. **One search finds the work.** `gh search issues --owner <org> --label <label>` names the repositories that have open
   issues for the daemon. A repository without one costs nothing. `repo_filter` has to fit the whole name.
2. **The daemon has its own clones**, in `~/shipwright-worktrees/<owner>/<repo>/clone`, made when a repository first has
   work. It builds from the default branch of each. It never touches a person's checkout.
3. **Each repository is worked on as `daemon --repo` would** (ADR-0079): the same code, with names that carry the
   repository. Only what holds for the whole daemon is new.
4. **One limit.** `max_parallel`, the auto-scaler, the priority lane, the pause after a usage limit and the count of
   failures in a row are for all repositories together. The daemon starts one job per repository in turn, so a long queue
   in one does not hold up the others.
5. **A repository that can't be cloned holds up nobody.** The daemon says so (`daemon.repo_failed`) and tries again after
   ten minutes. While GitHub does not answer, running jobs go on and the daemon asks less often.
6. **Settings that nothing read are gone:** `dashboard_url`, `health.heartbeat_timeout_s`, `health.checkpoint_enabled` and
   the file `config/defaults.json`. A test refuses a daemon setting that nothing reads.

7. **The dashboard names an issue `owner/name#5` while several repositories are at work**, and `5` while one is. The feed
   decides it once, for every event, job and waiting run, so a button never reaches the run of another repository.

## Consequences

- One search answers at most 1000 issues. With more open ones, a repository can wait until others have less.
- GitHub's search can show a new issue a little later than the repository itself does.
- The factory scenario `organization` runs it with three repositories: two are built, one is left out by the filter.
