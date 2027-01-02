"""The contestants in Harbor, the tool that runs the public SWE-rebench tasks.

Harbor agents are Python classes, so this is the one Python file here. `Shipwright` only installs the
bundle (`bundle.ts`), starts `run-task.sh` in the task's container and reads back what that wrote.
`PlainClaude` is Harbor's own Claude Code agent with the settings that docs/benchmark/public.md states, and
`PlainPi` is Harbor's own agent for Pi, a small harness of another maker, for a comparison of harnesses.
"""

import json
import re
from pathlib import Path
from typing import override

from harbor.agents.installed.base import (
    ApiError,
    ApiUsageLimitError,
    BaseInstalledAgent,
    with_prompt_template,
)
from harbor.agents.installed.claude_code import ClaudeCode
from harbor.agents.installed.node_install import nvm_node_install_snippet
from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

HERE = Path(__file__).parent
SIGN_IN = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL")
HOME = "/opt/shipwright-bench"

# The network is closed while a contestant works, and some images lack the packages that the grader
# downloads for itself. So both contestants start with them, as on a developer's machine.
FETCH_PACKAGES = """
cd "$(git rev-parse --show-toplevel)" || exit 0
git ls-files '*go.mod' | grep -v testdata | while read -r file; do
    (cd "$(dirname "$file")" && timeout 600 go mod download) || true
done
[ ! -f Cargo.lock ] || timeout 600 cargo fetch --locked || true
"""

# On some of GitHub's machines the closed network never answered a question for the model's address, for the
# whole try. So both contestants know the addresses before it closes. It still decides by name what to let through.
KEEP_ADDRESSES = """
for host in api.anthropic.com platform.claude.com claude.ai; do
    for wait in 1 5 15; do
        address="$(getent ahostsv4 "$host" | awk 'NR == 1 { print $1 }')"
        [ -z "$address" ] || { echo "$address $host" >>/etc/hosts; break; }
        sleep "$wait"
    done
done
"""

# Every tool that works without a person and without the web, on every file of the container. Harbor's own
# default skips all permission checks instead. Shipwright's rule is that no agent does, and with these
# the only thing left that Claude Code refuses is to change git's and its own settings by hand.
CLAUDE_TOOLS = (
    "Bash,Read,Glob,Grep,Edit(//**),Write,NotebookEdit,Task,Agent,TodoWrite,Skill,BashOutput,KillShell"
)


# Its change, for the verifier to learn from (ADR-0099). Reads the checkout and leaves it as it is, also git's index.
KEEP_CHANGE = """
cd "$(git rev-parse --show-toplevel)" || exit 0
export GIT_INDEX_FILE=/tmp/bench-index
{ git read-tree HEAD && git add -A . && git diff --cached --binary "$(cat /tmp/bench-base)"; } >/logs/agent/change.patch || true
"""


class PlainClaude(ClaudeCode):
    """Claude Code by itself: one prompt, the issue's text, until it says that it is done."""

    def __init__(self, logs_dir: Path, **kwargs):
        rules = {
            "permission_mode": "dontAsk",
            "allowed_tools": CLAUDE_TOOLS,
            "disable_web_search": True,
        }
        super().__init__(logs_dir, **(kwargs | rules))

    @staticmethod
    @override
    def name() -> str:
        return "plain-claude"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        await self.exec_as_agent(environment, command=FETCH_PACKAGES)
        await self.exec_as_agent(environment, command="git rev-parse HEAD >/tmp/bench-base")
        await self.exec_as_root(environment, command=KEEP_ADDRESSES)

    @override
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        try:
            await super().run(instruction, environment, context)
        finally:
            await self.exec_as_agent(environment, command=KEEP_CHANGE)


def last_model_error(log: str) -> str:
    """What the model's side said when Pi's last question to it failed, or "". Pi itself then ends as if all were well."""
    said = ""
    for line in log.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict) or event.get("type") != "message_end":
            continue
        message = event.get("message") or {}
        if message.get("role") == "assistant":
            failed = message.get("stopReason") == "error"
            said = (message.get("errorMessage") or "no reason given") if failed else ""
    return said


class PlainPi(Pi):
    """Pi by itself, with the four tools it starts with: read, write, edit and bash. It has no permission rules.

    It signs in with ANTHROPIC_API_KEY only: a subscription's token is for Claude Code.
    """

    @staticmethod
    @override
    def name() -> str:
        return "plain-pi"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        # As in Harbor's own agent, but some images set XDG_CONFIG_HOME: nvm then lands where Harbor does not look.
        await self.ensure_system_dependencies(environment, ("curl",))
        node = f"unset XDG_CONFIG_HOME; {nvm_node_install_snippet()}"
        package = f"@earendil-works/pi-coding-agent@{self._version}"
        await self.exec_as_agent(
            environment, command=f"{node} && npm install -g --ignore-scripts {package} && pi --version"
        )
        await self.exec_as_agent(environment, command=FETCH_PACKAGES)
        await self.exec_as_agent(environment, command="git rev-parse HEAD >/tmp/bench-base")
        await self.exec_as_root(environment, command=KEEP_ADDRESSES)

    @override
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        try:
            await super().run(instruction, environment, context)
        finally:
            await self.exec_as_agent(environment, command=KEEP_CHANGE)
        await environment.download_dir("/logs/agent", self.logs_dir)
        log = self.logs_dir / self._OUTPUT_FILENAME
        why = last_model_error(log.read_text() if log.exists() else "")
        if re.search(r"^(401|403|429)\b|credit balance|usage limit", why):
            raise ApiUsageLimitError(f"the model account stopped the run: {why[:300]}")
        # A 400 is Pi's own bad question, so it counts against Pi.
        if why and not why.startswith("400"):
            raise ApiError(f"the model did not answer: {why[:300]}")


class Shipwright(BaseInstalledAgent):
    """`shipwright pipeline start` on the task's own checkout, as a person would type it."""

    # A template of arms/, or none for the default one. See docs/benchmark/public.md, "Other arms".
    ARM: str | None = None

    def __init__(self, logs_dir: Path, bundle: str, effort: str = "high", **kwargs):
        super().__init__(logs_dir, **kwargs)
        self._bundle = Path(bundle)
        self._effort = effort

    @staticmethod
    @override
    def name() -> str:
        return "shipwright"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(
            environment,
            command=(
                "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "
                f"bubblewrap socat jq git procps >/dev/null && mkdir -p {HOME}"
            ),
        )
        await environment.upload_file(self._bundle, f"{HOME}/bundle.tar.gz")
        await environment.upload_file(HERE / "run-task.sh", f"{HOME}/run-task.sh")
        if self.ARM:
            await environment.upload_file(HERE / "arms" / f"{self.ARM}.json", f"{HOME}/arm.json")
        await self.exec_as_root(
            environment,
            command=(
                f"tar -xzf {HOME}/bundle.tar.gz -C {HOME} && rm {HOME}/bundle.tar.gz && "
                f"bash {HOME}/shipwright/scripts/lib/agent-sandbox.sh check"
            ),
        )
        await self.exec_as_agent(environment, command=FETCH_PACKAGES)
        await self.exec_as_root(environment, command=KEEP_ADDRESSES)

    @override
    @with_prompt_template
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        goal = f"{HOME}/goal.md"
        await self._upload_config_text(
            environment, content=instruction, remote_path=goal, filename="goal.md"
        )
        env = {k: v for k in SIGN_IN if (v := self._get_env(k))}
        env["BENCH_MODEL"] = (self.model_name or "").removeprefix("anthropic/")
        env["BENCH_EFFORT"] = self._effort
        if self.ARM:
            env["BENCH_TEMPLATE"] = f"{HOME}/arm.json"
        try:
            await self.exec_as_agent(
                environment, command=f"bash {HOME}/run-task.sh {goal}", env=env
            )
        finally:
            await environment.download_dir("/logs/agent", self.logs_dir)
            result = self._result()
            context.cost_usd = result.get("cost_usd")
            context.metadata = result
        if result.get("ended") == "account_refused":
            raise ApiUsageLimitError("the model account stopped the run")

    def _result(self) -> dict:
        file = self.logs_dir / "result.json"
        return json.loads(file.read_text()) if file.exists() else {}


class ShipwrightThin(Shipwright):
    """One agent session and the project's tests. It hands in its change and says whether it vouches for it."""

    ARM = "thin"

    @staticmethod
    @override
    def name() -> str:
        return "shipwright-thin"


class ShipwrightThinReview(Shipwright):
    """The thin arm and one stage more: a review."""

    ARM = "thin-review"

    @staticmethod
    @override
    def name() -> str:
        return "shipwright-thin-review"


class ShipwrightThinLocked(Shipwright):
    """The thin arm and one stage more: acceptance tests that are written and locked before the build."""

    ARM = "thin-locked"

    @staticmethod
    @override
    def name() -> str:
        return "shipwright-thin-locked"


class ShipwrightThinAttack(Shipwright):
    """The thin arm and one stage more: an agent tries to break the change with tests, and those are run."""

    ARM = "thin-attack"

    @staticmethod
    @override
    def name() -> str:
        return "shipwright-thin-attack"


class CrossTests(BaseInstalledAgent):
    """No contestant: it runs the tests of graded changes against each other (cross.ts). No model is asked."""

    def __init__(self, logs_dir: Path, script: str, bun: str, patches: str, **kwargs):
        super().__init__(logs_dir, **kwargs)
        self._files = {"cross-run.js": Path(script), "bun": Path(bun)}
        self._patches = Path(patches)

    @staticmethod
    @override
    def name() -> str:
        return "cross-tests"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(environment, command=f"mkdir -p {HOME} && chmod 755 {HOME}")
        for name, file in self._files.items():
            await environment.upload_file(file, f"{HOME}/{name}")
        await environment.upload_dir(self._patches, f"{HOME}/patches")
        await self.exec_as_root(environment, command=f"chmod -R a+rX {HOME} && chmod 755 {HOME}/bun")
        await self.exec_as_agent(environment, command=FETCH_PACKAGES)

    @override
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        try:
            await self.exec_as_agent(
                environment,
                command=f"{HOME}/bun {HOME}/cross-run.js {HOME}/patches /logs/agent/cross.json",
            )
        finally:
            await environment.download_dir("/logs/agent", self.logs_dir)
