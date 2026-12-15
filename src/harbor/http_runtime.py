"""Harbor adapter: one application process for all JSON lines in a task."""
import json
import shlex
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from harbor.agents.base import BaseAgent

LAUNCH = None


class RuntimeAgent(BaseAgent):
    @staticmethod
    def name():
        return 'genesis-runtime'

    def version(self):
        return '1'

    async def setup(self, environment):
        pass

    async def run(self, instruction, environment, context):
        lines = [line for line in instruction.split('\n') if line.strip()]
        if not lines:
            raise RuntimeError('runtime: http input')
        for line in lines:
            json.loads(line)
        dest = f'/tmp/{uuid4().hex}'
        with TemporaryDirectory() as tmp:
            source = Path(tmp) / 'requests'
            source.write_text(json.dumps(lines), encoding='utf-8')
            source.chmod(0o600)
            await environment.upload_file(source, dest)
        try:
            command = shlex.join(['python3', '-I', '/opt/record_http.py', dest, json.dumps(LAUNCH['http']), *LAUNCH['start']])
            result = await environment.exec(command=command, cwd=LAUNCH['cwd'], user='root')
        finally:
            await environment.exec(command=f'rm -f {dest}', user='root')
        if result.return_code:
            stage = {2: 'port', 3: 'start', 4: 'readiness', 5: 'request', 6: 'timeout', 7: 'crash'}.get(result.return_code, 'evidence')
            raise RuntimeError('runtime: http ' + stage)
