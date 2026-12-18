import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { agentCardCommand } from "./agent-card";

describe("agent-card CLI command", () => {
  test("prints valid A2A 0.2.0 Agent Card JSON", async () => {
    const io = captureIO();
    const rc = await agentCardCommand.run(["--url", "http://localhost:8767"], commandContext(io));
    expect(rc).toBe(0);
    const card = JSON.parse(io.outLines.join("")) as {
      protocolVersion: string;
      url: string;
      skills: Array<{ id: string }>;
    };
    expect(card.protocolVersion).toBe("0.2.0");
    expect(card.url).toBe("http://localhost:8767");
    expect(card.skills.some((s) => s.id === "mutate")).toBe(true);
  });
});
