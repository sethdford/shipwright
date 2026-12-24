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
   helpers (`judge-decorrelation.ts`, removed on 2026-12-24 because nothing called it) so judges and reviewers default
   to a different model family than the builder.

## Consequences

- Agents behind `SandboxAgentRunner` cannot reach host credentials, modify system paths, or make
  arbitrary outbound network requests.
- Adopting `SandboxAgentRunner` as the default CI/local runner requires an OCI image or Linux
  user-namespace support and a model API egress proxy where network isolation is enforced; this ADR
  remains `proposed` until live container integration tests validate those paths.

## Amendment (2026-12-22): `srt` is the backend for live agents

An audit found that no backend above can run a live agent. All of them cut the network, and the model
API with it. The `loop` and `pipeline` agents also ignored `SHIPWRIGHT_SANDBOX_BACKEND`, and since the
TypeScript port they had not sent `config/agent-permissions.json` to the CLI, so Claude's own Bash
sandbox was off for them.

- `CliAgentRunner` sends the policy with `--settings` on every call. A missing sandbox stops the agent.
- `srt`, Anthropic's sandbox runtime, supplies the egress proxy this ADR asked for. It wraps the whole
  CLI process, lets only the model API through, and is installed by the operator, not bundled. On Linux
  Claude's no-network Bash sandbox still runs inside it. On macOS sandboxes do not nest, so it replaces
  that one.
- `loop` and `pipeline` refuse every other backend. Running without a sandbox the operator asked for is
  worse than not running.
- Rejected: opening the network of the container backends. Without a filtering proxy that allows all
  egress.
- `blockReadsOutsideWorkingDirectories` hides the whole home folder from Bash commands, tools included:
  `bun` from `~/.bun/bin` was "command not found". `sandbox.filesystem.allowRead` reopens the folders
  where tools live, and no folder that holds a credential.
- `tools/ci/agent-sandbox-live.ts` runs the real CLI under the policy on macOS and Linux in CI, with a
  scripted stand-in for the model.

## Amendment (2026-12-22): the sandbox holds Bash, not a list of spellings

In CI run 5 of #4566 the build agent could not run tests or commit. The policy allowed Bash by command
prefix, and Claude Code refuses anything it cannot match: `bash x-test.sh; echo $?`, `cd scripts`, a
commit message built with `$(...)`. The refusal tells the agent to
stop. The refused commands of that run were not recorded, so this cause is inferred from a
reproduction with the same CLI version.

- The builder and the probing critic list plain `Bash`. For them, and only for them, the runners set
  `autoAllowBashIfSandboxed` (`sandboxFor`). A read-only call keeps it off.
- This does not give the agent more reach. It could already write a test script and run any program
  through it. What holds it is unchanged: no network, writes only to the workspace, protected paths
  read-only, and `failIfUnavailable`, so without a sandbox nothing runs. The deny list still applies.
- The sandbox hides `~/.gitconfig`, so the runner passes the git name and email in the environment.
- `loop` prints every call that the policy refused.
- Not changed: the bash path (`scripts/lib/agent-exec.sh`) still uses the prefix list.
