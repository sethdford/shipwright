import { describe, expect, test } from "bun:test";
import { buildAgentCard } from "./agent-card";

describe("A2A agent card domain", () => {
  test("produces spec-compliant A2A 1.0.0 card advertising frontier verification skills", () => {
    const card = buildAgentCard({ version: "4.1.0", url: "https://factory.example.com/" });
    expect(card.protocolVersion).toBe("1.0.0");
    expect(card.url).toBe("https://factory.example.com");
    expect(card.rpcEndpoint).toBe("https://factory.example.com/a2a");
    expect(card.capabilities.fencedSideEffects).toBe(true);
    expect(card.capabilities.sandboxedExecution).toBe(true);
    expect(card.capabilities.signedAttestations).toBe(true);
    const ids = card.skills.map((s) => s.id);
    expect(ids).toContain("spec-check");
    expect(ids).toContain("mutate");
    expect(ids).toContain("diff-verify");
    expect(ids).toContain("trust-attestation");
    expect(ids).toContain("exploit-redteam");
    expect(ids).toContain("model-roi");
  });
});
