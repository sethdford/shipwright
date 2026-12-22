import { expect, test } from "bun:test";
import { BUILDER_TOOLS, CRITIC_PROBE_TOOLS } from "../../contexts/delivery";
import { ENV_AUTHOR_TOOLS } from "../../contexts/platform";
import {
  AGENT_ALLOWED_TOOLS,
  AGENT_DENIED_TOOLS,
  sandboxFor,
  scopeAllowedTools,
} from "./agent-permissions";

test("builders and the probing critic get the policy's file tools, and Bash only inside the sandbox", () => {
  const allowed = new Set([...AGENT_ALLOWED_TOOLS, "Bash"]);
  for (const tools of [BUILDER_TOOLS, CRITIC_PROBE_TOOLS]) {
    for (const tool of scopeAllowedTools(tools)) expect(allowed.has(tool)).toBe(true);
    expect(sandboxFor(tools)).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      network: { allowedDomains: [] },
    });
  }
});

test("a caller that does not ask for plain Bash gets no command it did not list", () => {
  for (const tools of [["Read"], ["Read", "Bash(git log *)"], ENV_AUTHOR_TOOLS]) {
    expect(sandboxFor(tools).autoAllowBashIfSandboxed).toBe(false);
  }
});

test("the environment recipe author gets a subset of the policy, and cannot install or reach the network", () => {
  const allowed = new Set(AGENT_ALLOWED_TOOLS);
  for (const tool of scopeAllowedTools(ENV_AUTHOR_TOOLS)) expect(allowed.has(tool)).toBe(true);
  for (const tool of ENV_AUTHOR_TOOLS) expect(AGENT_DENIED_TOOLS).not.toContain(tool);
  expect(ENV_AUTHOR_TOOLS.some((t) => /npm|bun|pip|curl|Bash\(\*?\)$/.test(t))).toBe(false);
});
