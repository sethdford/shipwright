# Shipwright Policy Configuration

`config/policy.json` holds the settings of the Code Factory checks: which files are risky, which checks a change
needs, which docs go with which code, and what counts as evidence. It belongs to the repository; there is no
per-user copy.

Daemon and pipeline settings are not here. They are in `.claude/daemon-config.json`, the pipeline templates and the
switches in [`reference/switches.md`](reference/switches.md).

## Sections

| Section           | What it sets                                                                        | Read by                                                           |
| ----------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `riskTierRules`   | File patterns for each risk tier; the highest tier that matches wins                | `risk-policy-gate.yml`                                            |
| `mergePolicy`     | `requiredChecks` per tier, shown in the gate's summary                              | `risk-policy-gate.yml`                                            |
| `docsDriftRules`  | Docs that should change with a source file, and whether a miss warns or fails       | `risk-policy-gate.yml`                                            |
| `evidence`        | Collectors for `shipwright evidence`, and how old a result may be                   | `src/contexts/quality`                                            |
| `codeReviewAgent` | Marker and time limit of a review rerun, and which review threads close by themselves | `src/adapters/quality/gh-review-rerun-port.ts`, `auto-resolve-threads.yml` |
| `sweep`           | Hours after which the sweep calls a run stuck                                       | `shipwright-sweep.yml`                                            |

`mergePolicy` also has `requiredReviewers`, `requiredEvidence` and `requireDocsDriftCheck`. Nothing reads these
three, so they do not hold back a merge. GitHub's branch protection decides how many reviews a merge needs.

## Adding or removing a setting

Change `config/policy.json`, `config/policy.schema.json` and the code that reads the setting in one pull request.
`bun test tools/arch/policy-settings.test.ts` (part of `bun run check`) fails when the file does not match the
schema, or when no code reads a setting.
