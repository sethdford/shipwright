"""The two contestants in Harbor, the tool that runs the public SWE-rebench tasks.

Harbor agents are Python classes, so this is the one Python file here. `Shipwright` only installs the
bundle (`bundle.ts`), starts `run-task.sh` in the task's container and reads back what that wrote.
`PlainClaude` is Harbor's own Claude Code agent with the settings that docs/benchmark/public.md states.
"""

import json
from pathlib import Path
from typing import override

from harbor.agents.installed.base import (
    ApiUsageLimitError,
    BaseInstalledAgent,
    with_prompt_template,
)
from harbor.agents.installed.claude_code import ClaudeCode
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
