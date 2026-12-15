"""Each nonempty line is one literal JSON stdin request, in a new process.
The kit's start argv runs in main, not in the Python process running Harbor.
Only /opt/record.py writes the reply evidence.
"""
import json
import shlex
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from harbor.agents.base import BaseAgent

# The generator fills this in. Remote Harbor hosts receive Python modules,
# not the coordinator's harness.json.
LAUNCH = None


class RuntimeAgent(BaseAgent):
    @staticmethod
    def name():
        return "genesis-runtime"

    def version(self):
        return "1"

    async def setup(self, environment):
        pass

    async def run(self, instruction, environment, context):
        launch = LAUNCH
        for line in instruction.split("\n"):
            if not line.strip():
                continue
            json.loads(line)
            dest = f"/tmp/{uuid4().hex}"
            with TemporaryDirectory() as tmp:
                source = Path(tmp) / "request"
                source.write_text(line, encoding="utf-8")
                source.chmod(0o600)
                await environment.upload_file(source, dest)
            try:
                command = shlex.join(["python3", "-I", "/opt/record.py", "--evidence",
                                      "/evidence/replies", "--stdin", dest, "--", *launch["start"]])
                result = await environment.exec(command=command, cwd=launch["cwd"], user="root")
            finally:
                await environment.exec(command=f"rm -f {dest}", user="root")
            if result.return_code in (125, 126, 127):
                raise RuntimeError("runtime: program or recorder could not start")
