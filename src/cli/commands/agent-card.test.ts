import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { agentCardCommand } from "./agent-card";

describe("agent-card CLI command", () => {
  test("prints valid A2A 1.0.0 Agent Card JSON", async () => {
    const io = captureIO();
    const rc = await agentCardCommand.run(["--url", "http://localhost:8767"], commandContext(io));
    expect(rc).toBe(0);
    const card = JSON.parse(io.outLines.join("")) as {
      protocolVersion: string;
      url: string;
      rpcEndpoint: string;
      skills: Array<{ id: string }>;
    };
    expect(card.protocolVersion).toBe("1.0.0");
    expect(card.url).toBe("http://localhost:8767");
    expect(card.rpcEndpoint).toBe("http://localhost:8767/a2a");
    expect(card.skills.some((s) => s.id === "autonomous-pipeline")).toBe(true);
  });
});
