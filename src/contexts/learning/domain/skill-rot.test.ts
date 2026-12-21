import { describe, expect, test } from "bun:test";
import { auditSkillFreshness, extractSkillReferences, parseSkillName } from "./skill-rot";

describe("Repo2Skill-Evo Silent Skill-Rot Detector (arXiv:2608.21964)", () => {
  test("extracts concrete file paths, bun scripts, and CLI commands while ignoring template placeholders", () => {
    const md = `---
name: add-command
---
1. Edit \`src/cli/commands/index.ts\` and \`scripts/sw\`.
2. Ignore template \`src/contexts/<ctx>/domain/<name>.ts\`.
3. Run \`bun run docs:gen\` and \`shipwright eval audit\`.`;
    expect(parseSkillName(".claude/skills/add-command/SKILL.md", md)).toBe("add-command");
    const refs = extractSkillReferences(md);
    expect(refs.map((r) => `${r.kind}:${r.value}`)).toEqual([
      "file_path:src/cli/commands/index.ts",
      "file_path:scripts/sw",
      "npm_script:docs:gen",
      "cli_command:eval",
    ]);
  });

  test("flags drifted file paths, deleted npm scripts, and unknown CLI commands with repair hints", () => {
    const truth = {
      existingPaths: new Set(["src/cli/commands/index.ts", "scripts/sw"]),
      packageScripts: new Set(["docs:gen", "check"]),
      cliCommands: new Set(["eval", "rules"]),
    };
    const report = auditSkillFreshness(
      [
        {
          path: ".claude/skills/fresh/SKILL.md",
          name: "fresh",
          content:
            "Edit `src/cli/commands/index.ts` then run `bun run check` and `shipwright rules evolve`.",
        },
        {
          path: ".claude/skills/drifted/SKILL.md",
          name: "drifted",
          content:
            "Edit `scripts/sw-deleted.sh` then run `bun run old:script` and `shipwright ghost-cmd`.",
        },
      ],
      truth,
    );
    expect(report.fresh).toBe(false);
    expect(report.skillsAudited).toBe(2);
    expect(report.staleSkills).toBe(1);
    expect(report.entries[0]?.freshnessScore).toBe(100);
    expect(report.entries[1]?.stale).toBe(true);
    expect(report.entries[1]?.findings.map((f) => f.kind)).toEqual([
      "missing_file",
      "unknown_script",
      "unknown_command",
    ]);
  });
});
