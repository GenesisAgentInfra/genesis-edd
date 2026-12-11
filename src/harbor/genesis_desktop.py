"""Capture the real container display around the selected Harbor agent's run."""
import os
import shlex
import uuid
from pathlib import Path

from harbor.agents.factory import AgentFactory
from harbor.models.trial.config import AgentConfig


def selected_agent():
    name = os.environ["GENESIS_DESKTOP_AGENT"]
    if name == "genesis_desktop:DesktopAgent":
        raise ValueError("desktop recording needs the project's actual agent")
    return AgentFactory.get_agent_class_from_config(AgentConfig(name=name))


class DesktopAgent(selected_agent()):
    async def _recorder(self, environment, action):
        command = shlex.join(["python3", self._desktop_script, action, self._desktop_dir])
        result = await environment.exec(command=command, user="root")
        if result.return_code:
            raise RuntimeError(f"container display {action} failed: {result.stderr or result.stdout}")

    async def setup(self, environment):
        self._desktop_steps = int(os.environ.get("GENESIS_DESKTOP_STEPS", "1"))
        self._desktop_started = False
        self._desktop_logs = self.logs_dir
        self._desktop_dir = "/tmp/genesis-desktop-" + uuid.uuid4().hex
        self._desktop_script = self._desktop_dir + ".py"
        await environment.upload_file(Path(__file__).with_name("desktop_recorder.py"), self._desktop_script)
        await self._recorder(environment, "prepare")
        await super().setup(environment)

    async def _finish_recording(self, environment):
        await self._recorder(environment, "stop")
        self._desktop_logs.mkdir(parents=True, exist_ok=True)
        await environment.download_file(self._desktop_dir + "/desktop.mp4", self._desktop_logs / "desktop.mp4")

    async def run(self, instruction, environment, context):
        if not self._desktop_started:
            await self._recorder(environment, "start")
            self._desktop_started = True
        try:
            result = await super().run(instruction, environment, context)
        except BaseException as error:
            try:
                await self._finish_recording(environment)
            except Exception as capture_error:
                error.add_note(f"Could not retain interrupted display recording: {capture_error}")
            raise
        self._desktop_steps -= 1
        if self._desktop_steps == 0:
            await self._finish_recording(environment)
        return result
