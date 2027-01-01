# The pilot on July's tasks: Shipwright does not beat plain Claude Code

Played from December 27, 2026 to January 1, 2027, by the rules in [public.md](public.md): ten tasks of
`swe-rebench-07-2026`, the same model and machine for everybody, the benchmark's own hidden tests as the judge.

**This is not the measured comparison.** Shipwright was tried and repaired on these tasks between the plays, which helps
Shipwright, and ten tasks are few. The measured run on November's 100 tasks has not been played.

## Result

| Contestant | Solved | Cost | Cost per solved issue | Median time |
| --- | --- | --- | --- | --- |
| Plain Claude Code | **8 of 10** | $11.11 | $1.39 | 6 min |
| Shipwright, thin build, first time | 6 of 10 | $8.62 | $1.44 | 12 min |
| Shipwright, thin build, second time | 6 of 10 | $11.14 | $1.86 | 13 min |
| Shipwright, thin build with tests written first | 5 of 10 | $24.54 | $4.91 | 17 min |
| Shipwright, full pipeline | 1 of 10 | $46.41 | $46.41 | 40 min |

- **The full pipeline lost clearly.** Later, after repairs, six of its lost tasks were played once more: none was solved,
  for $21.52. One could not start. In the other five the agent had made a fix, and Shipwright's own checks or the 100-minute limit kept it from being
  handed in. Two of those fixes were graded afterwards, and both pass the hidden tests.
- **The thin build is not shown to differ from plain Claude Code.** 12 of 20 against 8 of 10 can be chance.
- **Writing the tests first did not help here.** The tests hold the agent's own reading of the issue. When the reading is wrong,
  they confirm it.
- **Shipwright's word was worth little.** Its thin builds called 25 changes finished; the hidden tests accept 13 of them.

## Task by task

✓ solved, ✗ handed in and wrong, – nothing handed in; then the cost in dollars.

| Task | Language | Plain | Full | Thin 1 | Thin 2 | Tests first |
| --- | --- | --- | --- | --- | --- | --- |
| arcadedb-4411 | Java | ✓ 0.51 | – 2.61 | ✓ 1.10 | ✓ 1.31 | ✓ 1.76 |
| floci-1325 | Java | ✓ 0.59 | – 5.79 | ✓ 0.81 | ✗ 0.73 | ✗ 1.87 |
| notebooklm-py-826 | Python | ✓ 0.66 | ✗ 4.37 | ✓ 0.55 | ✓ 0.81 | ✗ 1.04 |
| nanobot-4274 | Python | ✗ 1.47 | ✗ 7.66 | ✗ 1.44 | ✗ 1.35 | ✓ 5.17 |
| better-auth-10070 | TypeScript | ✓ 1.65 | – 6.66 | ✗ 0.50 | ✗ 1.22 | ✗ 3.02 |
| freellmapi-289 | TypeScript | ✓ 0.38 | – 2.50 | ✓ 0.50 | ✓ 0.47 | ✓ 2.92 |
| fallow-762 | Rust | ✓ 3.52 | ✗ 6.46 | ✗ 1.77 | ✓ 2.57 | ✗ 3.65 |
| lisette-657 | Rust | ✗ 0.94 | – 0.00 | ✗ 0.58 | ✗ 1.12 | ✗ 2.04 |
| agentsview-602 | Go | ✓ 0.95 | ✓ 10.37 | ✓ 0.62 | ✓ 0.81 | ✓ 1.84 |
| typescript-go-4062 | Go | ✓ 0.43 | – 0.00 | ✓ 0.74 | ✓ 0.74 | ✓ 1.24 |

## How to read it

- One try for each task. The three thin tries disagree on four of the ten tasks, so one try says little about one task.
- Tries that the machine or the network broke were played again and are left out, as the rules say. Three were of plain
  Claude Code.
- The full pipeline's column has the last try of its first pilot. Three tasks were played again in it after repairs; their
  first tries cost another $6.56 and solved nothing.
- Between the plays Shipwright changed. Before "Tests first" a test that fails only in the whole suite stopped
  counting against a change ([ADR-0104](../adr/0104-a-test-that-fails-only-in-the-crowd.md)). Before "Thin 2" its agents began to
  get the repository's own `CLAUDE.md` and `AGENTS.md`, which plain Claude Code always had.
- "Thin" is one agent session with Shipwright's checks around it
  ([ADR-0098](../adr/0098-a-thin-build-with-every-check-outside-it.md)). It always hands in its change, as plain Claude Code does.

The runs of the workflow, in order: 52120244802, 52126851920 and 52148224867 (plain and full), 52978579345 (full again),
53002022840 (thin 1), 53067917846 (tests first), 53130758599 (thin 2).

No further paid run of Shipwright is planned. [Pi](comparisons.md), a harness of another maker, is played on its own.
