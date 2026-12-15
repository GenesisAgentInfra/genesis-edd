"""Recorder contract tests without a desktop, network, Harbor runtime or agent."""
import asyncio
import hashlib
import json
import os
import shlex
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'src/harbor'))
import desktop_recorder as recorder


class Adapter:
    async def setup(self, environment):
        environment.events.append("setup")

    async def run(self, instruction, environment, context):
        environment.events.append(instruction)
        if instruction == "fail":
            raise ValueError("agent failed")
        return instruction


class Environment:
    def __init__(self):
        self.events = []

    async def upload_file(self, source, destination):
        self.events.append(source.name)

    async def exec(self, command, user):
        action = shlex.split(command)[2]
        self.events.append(action)
        self.assert_root = user == "root"
        receipt = dict(bytes=5, duration_seconds=1, capture_seconds=1)
        return SimpleNamespace(return_code=0, stdout=json.dumps(receipt))

    async def download_file(self, source, destination):
        self.events.append(destination.name)
        destination.write_bytes(b"movie")


class Recording(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.env = Environment()
        factory = SimpleNamespace(get_agent_class_from_config=lambda _: Adapter)
        modules = {"harbor.agents.factory": SimpleNamespace(AgentFactory=factory),
                   "harbor.models.trial.config": SimpleNamespace(AgentConfig=dict)}
        with patch.dict(sys.modules, modules), patch.dict(os.environ, GENESIS_DESKTOP_AGENT="app:Adapter"):
            from genesis_desktop import DesktopAgent
            self.agent = DesktopAgent()
        self.agent.logs_dir = self.dir

    async def test_single_capture_including_setup_and_every_step(self):
        with patch.dict(os.environ, GENESIS_DESKTOP_STEPS="2"):
            await self.agent.setup(self.env)
        for instruction in ("first", "last"):
            result = await self.agent.run(instruction, self.env, {})
            self.assertEqual(result, instruction)
        self.assertEqual(self.env.events, ["desktop_recorder.py","prepare","start","setup","first","last","stop","desktop.mp4"])
        self.assertTrue(self.env.assert_root)
        self.assertEqual((self.dir/"desktop.mp4").read_bytes(), b"movie")
        self.assertFalse(json.loads((self.dir/"desktop.json").read_text())["interrupted"])

    async def test_failure_keeps_its_error_and_movie(self):
        await self.agent.setup(self.env)
        with self.assertRaisesRegex(ValueError, "agent failed"):
            await self.agent.run("fail", self.env, {})
        self.assertTrue(json.loads((self.dir/"desktop.json").read_text())["interrupted"])
        self.assertEqual(self.env.events[-2:], ["stop","desktop.mp4"])

    async def test_cancellation_and_short_download_do_not_publish_a_partial_movie(self):
        await self.agent.setup(self.env)
        async def incomplete(source, destination):
            destination.write_bytes(b"m")
        self.env.download_file = incomplete
        with patch.object(Adapter, "run", side_effect=asyncio.CancelledError):
            with self.assertRaises(asyncio.CancelledError):
                await self.agent.run("cancel", self.env, {})
        self.assertEqual(self.env.events[-1], "stop")
        self.assertFalse((self.dir/"desktop.mp4").exists())

    def test_nonempty_header_does_not_signal_readiness(self):
        process = Mock(pid=5)
        process.poll.return_value = None
        log = self.dir/"ffmpeg.log"
        log.write_text("frame=0\n")
        (self.dir/"desktop.mp4").write_bytes(b"header")
        with patch.object(recorder, "launch", return_value=process), patch.object(recorder.time, "sleep") as sleep:
            sleep.side_effect = lambda _: log.write_text("frame=1\n")
            recorder.start(self.dir, ":99")
            sleep.assert_called_once()
        self.assertEqual(json.loads((self.dir/"capture.json").read_text())["pid"], 5)

    def test_readings_count_packets_and_flag_a_black_display(self):
        movie = self.dir/"desktop.mp4"
        movie.write_bytes(b"movie")
        stream = dict(codec_name="h264",width=100,height=200,nb_frames="45",duration="3",nb_read_packets="45")
        with patch.object(recorder.subprocess, "run") as probe:
            probe.return_value = SimpleNamespace(stdout=json.dumps({"streams":[stream]}),stderr="")
            measured = recorder.measure(movie, 2.94, "black_start:0 black_end:2.94 black_duration:2.94")
            self.assertTrue(measured["black_display"])
            self.assertEqual(measured["sha256"], hashlib.sha256(b"movie").hexdigest())
            self.assertFalse(recorder.measure(movie, 2.94, "black_start:0 black_end:1 black_duration:1")["black_display"])
            stream["nb_read_packets"] = "4"
            probe.return_value.stdout = json.dumps({"streams":[stream]})
            with self.assertRaisesRegex(RuntimeError, "Incomplete"):
                recorder.measure(movie, 2.94, "")


if __name__ == "__main__":
    unittest.main()
