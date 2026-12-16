"""Exercise the shipped HTTP handler, generated agents and technical verifier without Harbor."""
import asyncio
import hashlib
import http.client
import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import threading
from types import SimpleNamespace
from unittest.mock import patch

sources = json.load(sys.stdin)
module = {'__name__': 'stub'}
exec(sources['stub'], module)
server = module['ThreadingHTTPServer'](('127.0.0.1', 0), module['Stub'])
threading.Thread(target=server.serve_forever, daemon=True).start()
connection = http.client.HTTPConnection


def connect(host, port, timeout):
    assert host in ('writer', 'edd-model') and port == 8080
    return connection(*server.server_address, timeout=timeout)


def call(path, data=None):
    conn = connection(*server.server_address, timeout=3)
    try:
        conn.request('GET' if data is None else 'POST', path, None if data is None else json.dumps(data),
                     {'Authorization': 'Bearer PRIVATE_HEADER'})
        response = conn.getresponse()
        response.read()
        return response.status
    finally:
        conn.close()


def verify(state):
    expected = dict(cwd='/app', start=['example'], input=hashlib.sha256(b'{}').hexdigest(), services=['edd-model'])
    expected['model'] = dict(alias='writer', env='WRITER_URL', basePath='', tokenEnv='WRITER_TOKEN')
    reply = dict(cwd='/app', argv=['example'], stdin='{}', stdout='{}', exit_status=0)
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root/'checks.json').write_text(json.dumps(expected))
        (root/'reply').write_text(json.dumps(reply))
        paths = {'/evidence/replies/0001.json': root/'reply', '/logs/verifier': root, str(root/'verify_runtime.py'): root/'verify_runtime.py'}
        with patch('pathlib.Path', side_effect=paths.__getitem__):
            exec(sources['verifier'], {'__name__': '__main__', '__file__': str(root/'verify_runtime.py')})
        rows = json.loads((root/'check-results.json').read_text())['results']
        assert rows[-1] == dict(id='service-edd-model', result='fail' if state == 'evidence' else 'pass', evidence=state)


async def adapter_report(source, expected):
    with patch.dict(sys.modules, {'harbor.agents.base': SimpleNamespace(BaseAgent=object)}):
        adapter = {}
        exec(source, adapter)
    async def application(*args):
        pass
    async def execute(command, user):
        argv = shlex.split(command)
        assert argv[:3] == ['python3', '-I', '-c'] and user == 'root'
        printed = []
        exec(argv[3], {'print': printed.append})
        return SimpleNamespace(return_code=0, stdout=printed[0])
    adapter['ApplicationAgent'].run = application
    with tempfile.TemporaryDirectory() as folder:
        agent = adapter['RuntimeAgent']()
        agent.logs_dir = Path(folder)
        await agent.run('', SimpleNamespace(exec=execute), None)
        report = (agent.logs_dir/'model-usage.json').read_text()
        assert 'PRIVATE' not in report and json.loads(report) == expected
    for bad in [None, {'headers': 'PRIVATE'}, {**expected, 'requests': True}, {**expected, 'keysets': {'PRIVATE': 1}}]:
        assert adapter['validated_usage'](bad) is None


try:
    with patch('http.client.HTTPConnection', connect):
        assert call('/health') == 200
        assert call('/v1/v1/chat/completions', {'messages': []}) == 404
        assert call('/v1/chat/completions', {'messages': [], 'stream': True}) == 400
        os.environ['WRITER_URL'] = 'http://writer:8080/v1'
        os.environ['WRITER_TOKEN'] = 'genesis-test-writer'
        verify('evidence')
        os.environ['WRITER_URL'] = 'http://writer:8080'
        with patch.dict(os.environ, {'WRITER_TOKEN': 'WRONG'}):
            verify('evidence')
        verify('ready')
        assert call('/v1/chat/completions', {'messages': [
            {'role': 'system', 'content': 'PRIVATE_SYSTEM'},
            {'role': 'user', 'content': '{"z":"PRIVATE_VALUE","PRIVATE_KEY":1}'},
            {'role': 'user', 'content': 'PRIVATE_TEXT'}]}) == 200
        verify('observed')
        key = hashlib.sha256(b'["PRIVATE_KEY","z"]').hexdigest()
        for source in sources['adapters']:
            asyncio.run(adapter_report(source, dict(requests=1, user_messages=2, keysets={key: 1}, other=1)))
finally:
    server.shutdown()
    server.server_close()
print('verified')
