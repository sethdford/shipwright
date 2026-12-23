import type { DecomposeAnalysis } from "../contexts/planning";

/** An issue split into three subtasks, each waiting for the one before. */
export function sampleDecomposeAnalysis(issueNum: number): DecomposeAnalysis {
  return {
    issue_number: issueNum,
    complexity_score: 85,
    estimated_hours: 12,
    should_decompose: true,
    reasoning: "Issue involves major architectural changes",
    subtasks: [
      {
        title: "Subtask 1: Design phase",
        description: "Plan and document the new architecture",
        acceptance_criteria: ["Design approved", "Architecture documented"],
        test_approach: "Code review",
        depends_on: [],
        estimated_hours: 3,
      },
      {
        title: "Subtask 2: Implementation phase",
        description: "Implement core changes",
        acceptance_criteria: ["Core features working", "Tests pass"],
        test_approach: "Unit tests",
        depends_on: [0],
        estimated_hours: 6,
      },
      {
        title: "Subtask 3: Integration & testing",
        description: "Integrate changes and add tests",
        acceptance_criteria: ["Integration complete", "E2E tests pass"],
        test_approach: "Integration tests",
        depends_on: [1],
        estimated_hours: 3,
      },
    ],
  };
}
