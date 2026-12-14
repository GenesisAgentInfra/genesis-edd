"""Capture the real container display around the selected Harbor agent's run."""
import json
import os
import shlex
import tempfile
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
        return result.stdout

    async def setup(self, environment):
        self._desktop_steps = int(os.environ.get("GENESIS_DESKTOP_STEPS", "1"))
        self._desktop_logs = self.logs_dir
        self._desktop_dir = "/tmp/genesis-desktop-" + uuid.uuid4().hex
        self._desktop_script = self._desktop_dir + ".py"
        await environment.upload_file(Path(__file__).with_name("desktop_recorder.py"), self._desktop_script)
        await self._recorder(environment, "prepare")
        # Browser adapters may open their first window during setup.
        await self._recorder(environment, "start")
        try:
            await super().setup(environment)
        except BaseException as error:
            await self._finish_recording(environment, error)
            raise

    async def _finish_recording(self, environment, error=None):
        try:
            metadata = json.loads(await self._recorder(environment, "stop"))
            metadata["interrupted"] = error is not None
            self._desktop_logs.mkdir(parents=True, exist_ok=True)
            # An interrupted transfer must not leave a partial desktop.mp4.
            with tempfile.TemporaryDirectory(dir=self._desktop_logs) as temp:
                movie = Path(temp) / "desktop.mp4"
                await environment.download_file(self._desktop_dir + "/desktop.mp4", movie)
                if not movie.is_file() or movie.is_symlink() or movie.stat().st_size != metadata["bytes"]:
                    raise RuntimeError("Incomplete desktop download")
                receipt = movie.with_suffix(".json")
                receipt.write_text(json.dumps(metadata))
                receipt.replace(self._desktop_logs / receipt.name)
                movie.replace(self._desktop_logs / movie.name)
            if metadata["duration_seconds"] + 0.25 < metadata["capture_seconds"]:
                raise RuntimeError("Desktop recording ended before the last invocation")
        except Exception as capture_error:
            if error is None:
                raise
            if hasattr(error, "add_note"):
                error.add_note(f"Could not retain interrupted display recording: {capture_error}")

    async def run(self, instruction, environment, context):
        try:
            result = await super().run(instruction, environment, context)
        except BaseException as error:
            await self._finish_recording(environment, error)
            raise
        self._desktop_steps -= 1
        if self._desktop_steps == 0:
            await self._finish_recording(environment)
        return result
