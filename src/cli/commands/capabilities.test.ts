import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { capabilitiesCommand } from "./capabilities";

describe("capabilities CLI command", () => {
  test("prints Markdown table when --markdown is passed", async () => {
    const io = captureIO();
    const rc = await capabilitiesCommand.run(
      ["--domain", "governance", "--markdown"],
      commandContext(io),
    );
    expect(rc).toBe(0);
    const out = io.outLines.join("");
    expect(out).toStartWith(
      "| Domain | Verb | CLI Command | MCP Tool | Side Effects | Summary |\n",
    );
    expect(out).toContain(
      "| governance | guard | `sw guard synthesize` | `shipwright_guard_synthesize` |",
    );
  });

  test("prefers --json when both --json and --markdown are passed", async () => {
    const io = captureIO();
    const rc = await capabilitiesCommand.run(
      ["--domain", "governance", "--markdown", "--json"],
      commandContext(io),
    );
    expect(rc).toBe(0);
    const parsed = JSON.parse(io.outLines.join("")) as { schema: number; count: number };
    expect(parsed.schema).toBe(1);
    expect(parsed.count).toBeGreaterThan(0);
  });

  test("supports --markdown on resolve subcommand", async () => {
    const io = captureIO();
    const rc = await capabilitiesCommand.run(
      ["resolve", "governance", "guard", "--markdown"],
      commandContext(io),
    );
    expect(rc).toBe(0);
    const lines = io.outLines.join("").trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain("| governance | guard | `sw guard synthesize` |");
  });
});
