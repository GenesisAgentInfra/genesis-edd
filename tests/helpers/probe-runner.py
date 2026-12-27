"""Offline runner for the CLI integration test. Replace only HTTP, not packaging or verification."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from hosted_job_synthetic import client, artifact, seal

sys.argv.pop(0)
mode = os.environ.get('PROBE_TEST_MODE')
trace = Path(os.environ['PROBE_TEST_TRACE'])
job = os.urandom(16).hex()


def send(method, route, body=None, *, metadata=None, **kwargs):
    if route == client.RECOVERY:
        return None  # simulate a pre-upgrade runner
    global data, status
    if method == 'POST':
        assert route == '/v1/jobs'
        with tarfile.open(fileobj=io.BytesIO(body)) as archive:
            names = set(archive.getnames())
            cfg = json.load(archive.extractfile('options.json'))
            assert cfg['desktop'] is False and 'model' not in cfg and 'model_provider' not in cfg
            assert cfg['proof']['kind'] == 'runtime_probe' and cfg['agent'] == 'genesis_runtime:RuntimeAgent'
            assert 'kit/genesis_runtime.py' in names and 'task/tests/verify_runtime.py' in names
            assert 'task/environment/.edd-source/main.py' in names
            assert 'task/environment/.edd-source/.genesis/edd/harness/environment/Dockerfile' in names
            assert not any('/.env' in name or '/verification/' in name or '/.git/' in name for name in names)
            assert b'NEVER_SEND' not in b''.join(archive.extractfile(name).read() for name in names)
            assert '${GENESIS_EDD_' not in archive.extractfile('task/environment/docker-compose.yaml').read().decode()
            checks = json.load(archive.extractfile('task/tests/checks.json'))['checks']
            if mode == 'seeded':
                seed = 'task/environment/standins/notion.json'
                assert json.load(archive.extractfile(seed)) == {'collections': {'pages': [{'id': 'probe-page', 'label': 'PROBE_ONLY'}]}}
                assert b'PROBE_ONLY' not in b''.join(archive.extractfile(name).read() for name in names if name != seed)
        identity = dict(cfg['cloud'], input_sha256=hashlib.sha256(body).hexdigest(), job=job)
        assert identity['mode'] == metadata['X-Genesis-Mode'] == 'eval'
        if os.getenv('GENESIS_EDD_SYNTHETIC_CLOUD_ROOT'):
            sys.path.insert(0, str(Path(os.environ['GENESIS_EDD_SYNTHETIC_CLOUD_ROOT'])/'runner'))
            import jobs
            assert jobs.validate_submission(metadata, body, lambda: json.loads(Path(os.environ['PROBE_TEST_CATALOG']).read_text())).input_sha256 == identity['input_sha256']
        trace.write_text(json.dumps(cfg['proof']))
        rows = [dict(id=c['id'], result='fail' if c['id'] == mode else 'pass', evidence='ready' if c['id'].startswith('service-') else c['id']) for c in checks]
        if mode == 'seeded':
            next(row for row in rows if row['id'] == 'service-notion')['evidence'] = 'observed'
        reward = int(all(c['result'] == 'pass' for c in rows))
        raw = lambda obj: json.dumps(obj).encode()
        files = {'harbor/probe/result.json': raw(dict(exception_info=None, verifier_result={'rewards': {'reward': reward}})),
                 'harbor/probe/verifier/reward.json': raw(dict(reward=reward)),
                 'harbor/probe/verifier/check-results.json': raw(dict(results=rows))}
        vm = dict(identity, proof=cfg['proof'], harbor_exit=0, eval_count=1, runtime_ready=False)
        if mode == 'unbound':
            del vm['proof']
        if mode == 'swapped':
            vm['proof']['context_sha256'] = '0'*64
        data, status = artifact(seal(vm, files), files)
        status.update(identity)
        return {'job': job}
    assert method == 'GET'
    if route == '/v1/jobs/'+job+'/result':
        return data
    assert route == '/v1/jobs/'+job
    return status


client.request = send
client.main()
