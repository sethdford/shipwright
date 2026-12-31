# 0101. A rule comes with its evidence, and a person merges it

Status: accepted
Date: 2026-12-31
Extends: [ADR-0010](0010-repository-lessons-and-governance-pack.md), [ADR-0100](0100-only-a-command-that-ran-is-a-fact.md)

## Context

What agents miss in unfamiliar code is seldom how it is built, which they can read. It is the few rules that
nobody wrote where they look: a note for each change, a file that a program writes, the oldest version that has to
work, a module that must not be imported. A model that is asked to describe conventions also names some that the
code does not follow, and a wrong rule costs more than none.

## Decision

1. **Rules are found without a model.** `shipwright governance rules` looks for four kinds: change notes, generated
   files, oldest supported versions and forbidden imports. Each comes from the project's settings or its history.
2. **Each is tried against the repository first.** The search looks for places that break the rule. A habit counts
   when at least 8 in 10 of the last changes kept it, and there were at least 10. A version counts when the workflows
   do not test another one as the oldest. A module counts as forbidden when nothing imports it. What fails is listed
   as refused, with the reason.
3. **A person accepts a rule by merging it.** `--write` puts each rule into `.shipwright/standards`, with its evidence
   and the exceptions found. Runs read standards from the base branch, so a rule means nothing before the merge.
4. **A rule holds only while its evidence is there.** The file names the text that shows it. When that text is gone,
   the rule is held back at once, without anybody marking it.
5. **A rule speaks up when a change touches its paths.** The builder gets the rules in its brief. Before
   the tests, the rules on its paths that can be checked without a model are held against it, also in a thin build. A
   break goes back to the builder once. After that it is printed and left to the reviewers, because a rule may have an
   exception.

## Consequences

- On four projects the first search was wrong twice: it took a line about shell completion, and an instruction not to
  edit files, for marks of generated files. The mark now has to say both that the file is generated and that it is not
  to be edited, or be one of the two usual forms.
- A repository without history, such as an unpacked archive, shows no habits, and the search says so.
- Rules that no setting and no history shows are still written by people.
- In a repository of others the rules stay in the operator's copy. Nothing is proposed to its owners.
