import { describe, expect, test } from "bun:test";
import { buildShipwrightMcpHandlers } from "../cli/commands/mcp-handlers";

describe("Project Groundtruth Wave 2: Real Intelligence & Closed-Loop Learning", () => {
  test("M20.4: MCP shipwright_redteam_scan uses real scanDiffAttackSurface beyond 3 toy regexes", async () => {
    const handlers = buildShipwrightMcpHandlers();
    const scan = handlers.shipwright_redteam_scan;
    expect(scan).toBeDefined();
    const res = (await scan?.({
      diff: `+const q = \`SELECT * FROM users WHERE id = \${userId}\`;\n+execSync("sh -c " + cmd);`,
    })) as { matched: boolean; findings: string[]; candidates: unknown[] };
    expect(res.matched).toBe(true);
    expect(res.candidates.length).toBeGreaterThan(0);
  });
});
