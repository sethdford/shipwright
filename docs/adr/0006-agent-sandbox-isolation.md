# 0006. Container and user-namespace agent sandbox isolation

Status: proposed · Date: 2026-12-10

## Context

Autonomous agents run untrusted prompts and execute repository code. Even with F9 token scrubbing
and tool allowlists, running an agent directly in the host filesystem and network namespace exposes
operator credentials (`~/.config/gh`, `~/.ssh`, `~/.aws`, `~/.gitconfig`), ambient localhost
services, and unmonitored egress. Reviewers and judges also default to the builder's model
(`#8819`), weakening independence.

## Decision

1. **Isolated `AgentRunner` adapter (`src/adapters/agent/sandbox-agent-runner.ts`).** Implement an
   OS/container isolation adapter behind the existing `AgentRunner` port supporting OCI containers
   (`docker` / `podman`) and Linux user namespaces (`bwrap`).
2. **Fail-closed sandbox invariants (`src/adapters/agent/sandbox-policy.ts`).** Every sandboxed
   invocation must enforce:
   - Non-root execution (`uid >= 1`, `gid >= 1`; root is refused).
   - Read-only root filesystem (`--read-only` or `--ro-bind / /`) with a bounded `noexec,nosuid`
     `/tmp` tmpfs.
   - Network isolation (`--network none` or `--unshare-all`).
   - Dropped Linux capabilities (`--cap-drop ALL`, `no-new-privileges:true`) and bounded PIDs/memory.
   - Scrubbed allowlisted environment (`agentEnv()`) with `HOME=/tmp/sw-agent-home`,
     `GIT_CONFIG_GLOBAL=/dev/null`, and host config directories stripped.
   - Zero workspace mount for `decide()` calls, and explicit `:ro` workspace mounts for
     reviewers, verifiers, and judges.
3. **Model decorrelation (`#8819`).** Provide pure model-decorrelation and position-swapping
   helpers (`src/contexts/quality/domain/judge-decorrelation.ts`) so judges and reviewers default
   to a different model family than the builder.

## Consequences

- Agents behind `SandboxAgentRunner` cannot reach host credentials, modify system paths, or make
  arbitrary outbound network requests.
- Adopting `SandboxAgentRunner` as the default CI/local runner requires an OCI image or Linux
  user-namespace support and a model API egress proxy where network isolation is enforced; this ADR
  remains `proposed` until live container integration tests validate those paths.
