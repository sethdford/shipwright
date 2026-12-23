# 0057. A CI run that waits for a person outlives its machine

Status: accepted
Date: 2026-12-23
Extends: [ADR-0050](0050-a-run-waits-when-its-budget-is-spent.md)

## Context

A run that has spent its budget waits for a person. On GitHub Actions its machine is deleted a minute later,
and the branch, the locked tests and the journal with it. The run for #119 built 905 lines in 46 minutes for
$15.92, passed its acceptance tests, and stopped before its review at a budget of $12. The issue said to run
`shipwright pipeline approve review` "where the run was started", which no longer existed.

## Decision

1. **The workflow keeps a waiting run** as the artifact `waiting-run-<issue>` for 30 days: the branch as a git
   bundle, the state file, the pipeline artifacts, the locked acceptance tests and the durability database
   (`scripts/ci/waiting-run.sh save`).
2. **Starting the workflow with `approve_run=<run id>` is the approval.** Only someone who can start workflows in
   the repository can do that. A new machine restores the run, approves the stage where it waits, and resumes.
3. **Only a run of `shipwright-pipeline.yml` on the same branch of the same repository is taken up.** Any workflow
   can upload an artifact of that name, also one that a pull request started.
4. **The signing keys are not kept.** Artifacts of a public repository are public. The new machine signs with its
   own keys.
5. **The limit stays as it is.** Nothing here approves a stage or raises a budget without a person.

## Consequences

- The issue names the command to type. Outside that workflow the answer is still `pipeline approve`.
- The run ledger says `waiting` for such a run. It used to say `succeeded`.
- An approval after 30 days starts nothing: the step fails and says why.
- `bun run factory:carry` deletes the first machine for real and lets a second one finish the run.
