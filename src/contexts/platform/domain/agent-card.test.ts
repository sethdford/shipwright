import { describe, expect, test } from "bun:test";
import { buildAgentCard } from "./agent-card";

describe("A2A agent card domain", () => {
  test("produces spec-compliant A2A 1.0.0 card that lists the skills POST /a2a answers", () => {
    const card = buildAgentCard({ version: "4.1.0", url: "https://factory.example.com/" });
    expect(card.protocolVersion).toBe("1.0.0");
    expect(card.url).toBe("https://factory.example.com");
    expect(card.rpcEndpoint).toBe("https://factory.example.com/a2a");
    expect(card.capabilities.fencedSideEffects).toBe(true);
    expect(card.capabilities.sandboxedExecution).toBe(true);
    expect(card.capabilities.signedAttestations).toBe(true);
    const ids = card.skills.map((s) => s.id);
    expect(ids).toEqual(["autonomous-pipeline", "spec-check", "model-roi"]);
  });
});
