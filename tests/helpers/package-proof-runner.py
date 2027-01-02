"""Offline eval check: replace only the hosted client's HTTP transport."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from hosted_job_synthetic import artifact, client, seal

sys.argv.pop(0)
mode = os.environ.get('PACKAGE_TEST_MODE')
attempt = 0
offers = 0
handed_off = False
if sys.argv[1] == '--cloud-quota':
    if mode == 'unavailable':
        sys.exit(1)
    print(json.dumps(dict(limited=True, limit=100, remaining=1 if mode == 'short' else 100,
                          retry_at=1900000000 if mode == 'short' else None)))
    sys.exit(0)


def raw(value):
    return json.dumps(value).encode()


def send(method, route, body=None, *, metadata=None, **kwargs):
    global data, status, job, attempt, offers, handed_off
    receipt = Path(os.environ['PACKAGE_TEST_TRACE']+'.receipt')
    if method == 'GET' and route.startswith('/v1/jobs/') and not route.endswith('/model-key'):
        saved = receipt.with_name(route.split('/')[3])
        if saved.with_suffix('.lost').exists():
            saved.with_suffix('.lost').unlink()
            raise TimeoutError()
        if route.endswith('/result') and saved.exists() and (mode == 'lost-result' or mode == 'lost-second' and attempt == 2):
            raise TimeoutError()
        if saved.exists() and (mode != 'application-model' or handed_off or not attempt):
            return saved.with_suffix('.tgz').read_bytes() if route.endswith('/result') else json.loads(saved.read_text())
    if route == client.RECOVERY:
        assert method == 'GET' and body is None
        key = metadata.get('Idempotency-Key')
        reply = dict(format='genesis.recovery/1', fingerprint=metadata['X-Genesis-Fingerprint'])
        if mode == 'detached':
            if key:
                raise ConnectionResetError()
            return dict(reply, key='g1.100000.'+'a'*32+'.'+'b'*64)
        if key:
            reply.update(request_sha256=hashlib.sha256(key.encode()).hexdigest())
            if mode == 'rejoin':
                status = json.loads(receipt.read_text())
                data = receipt.with_suffix('.tgz').read_bytes()
                job = status['job']
                return dict(reply, status='accepted', job=job)
            if mode in ('pending', 'not_accepted'):
                return dict(reply, status=mode)
        return None  # simulate a pre-upgrade runner
    if mode == 'application-model':
        if route == '/healthz':
            assert method == 'GET'
            return dict(model_key='rsa-oaep-sha256-v1', model_upstream='openai-https-v1')
        if route.endswith('/model-key'):
            assert route == '/v1/jobs/'+job+'/model-key' and not handed_off
            if method == 'GET':
                offers += 1
                if offers < 3:
                    return {}
                return dict(public_key=os.environ['SYNTHETIC_PUBLIC_KEY'], payload_sha256=status['input_sha256'])
            assert method == 'POST' and offers == 3 and len(json.loads(body)['ciphertext']) == 512
            handed_off = True
            status['audit']['model_handoff'] = 'consumed'
            receipt.with_name(job).write_text(json.dumps(status))
            return {'accepted': True}
    if method == 'POST':
        assert route == (client.GUARDED if mode == 'detached' else '/v1/jobs')
        attempt += 1
        job = os.urandom(16).hex()
        if os.getenv('GENESIS_EDD_SYNTHETIC_CLOUD_ROOT'):
            sys.path.insert(0, str(Path(os.environ['GENESIS_EDD_SYNTHETIC_CLOUD_ROOT'])/'runner'))
            import jobs
            assert jobs.validate_submission(metadata, body, lambda: {}).input_sha256 == hashlib.sha256(body).hexdigest()
        with tarfile.open(fileobj=io.BytesIO(body)) as archive:
            names = archive.getnames()
            assert b'NEVER_SEND' not in b''.join(archive.extractfile(name).read() for name in names)
            cfg = json.load(archive.extractfile('options.json'))
            if mode == 'application-model':
                assert 'OPENAI_API_KEY' not in os.environ and 'FAKE-LOCAL-KEY' not in str(sys.argv)
                assert b'FAKE-LOCAL-KEY' not in b''.join(archive.extractfile(name).read() for name in names)
                assert 'source' not in cfg and cfg['model_provider'] == 'openai'
            if mode in ('application', 'application-model') and 'proof' not in cfg:
                proof = None
                declared = json.load(archive.extractfile('task/tests/checks.json'))
                results = json.load(archive.extractfile('task/environment/.edd-source/app/results.json'))
                expected = results[Path(sys.argv[1]).name]
            else:
                proof = cfg['proof']
                assert cfg['cloud']['mode'] == metadata['X-Genesis-Mode'] == 'eval'
                assert not cfg['desktop'] and 'model' not in cfg and 'model_provider' not in cfg
                fixture = proof['kind'] == 'package_fixture'
                assert cfg['agent'] == ('genesis_fixture:FixtureAgent' if fixture else 'nop')
                assert [s for s in names if s.startswith('kit/')] == (['kit/genesis_fixture.py'] if fixture else [])
                declared = json.load(archive.extractfile('task/tests/checks.json'))
                expected = next((f['expect'] for f in declared['fixtures'] if f['name'] == proof.get('fixture')), {})
                if proof['kind'] == 'package_patch' or not fixture and any(c.get('kind') == 'code_test' for c in declared['checks']):
                    code = json.load(archive.extractfile('task/environment/.edd-source/app/probe.json'))
                    expected = {'c2': code['submit-success-s1']['c2']}
        with open(os.environ['PACKAGE_TEST_TRACE'], 'a') as trace:
            print(json.dumps(dict(proof=proof, job=job, attempt=attempt)), file=trace)
        if mode == 'limit' and proof['kind'] == 'package_probe':
            raise client.HourlyLimit()
        if mode == 'lost':
            raise TimeoutError()
        if mode == 'review-edit':
            review = Path(sys.argv[3]).resolve().parents[3]/'review'/'1.json'
            with review.open('a') as f:
                f.write(' ')
        rows, generated = [], {}
        for check in declared['checks']:
            key = check['id']
            result = expected.get(key, 'unknown')
            if result == 'pass' and 'rule' in check:
                result = 'unknown'
                generated[key] = dict(real=result, stability=[dict(snapshot='a'*64, value='b'*64)],
                                      mutations=[dict(name='missing', expect='fail', got='pass' if mode == 'near' else 'fail')])
            rows.append(dict(id=key, result=result, evidence=key))
        reward = int(all(c['result'] == 'pass' for c in rows))
        trial = 'harbor/'+job+'/'
        step = declared['checks'][0].get('at')
        verifier = trial + ('steps/'+step+'/' if step else '') + 'verifier/'
        usage = {'agent_result': {'cost_usd': attempt / 10}} if not proof and os.getenv('PACKAGE_TEST_USAGE') == 'yes' else {}
        files = {trial+'result.json': raw(dict(exception_info=None, verifier_result={'rewards': {'reward': reward}}, **usage)),
                 verifier+'reward.json': raw(dict(reward=reward)), verifier+'check-results.json': raw(dict(results=rows))}
        if mode == 'application-model' and not proof:
            files[verifier+'behavior.json'] = raw({'observed': {'usage': {
                'prompt_tokens': 17, 'completion_tokens': 6, 'total_tokens': 23, 'cost_usd': 9}}})
        if generated:
            files[verifier+'nearmiss.json'] = raw(dict(checks=generated))
        identity = dict(cfg['cloud'], input_sha256=hashlib.sha256(body).hexdigest(), job=job)
        if mode == 'swap' and attempt == 2:
            proof['context_sha256'] = '0'*64
        vm = dict(identity, harbor_exit=0, eval_count=1, runtime_ready=False)
        if mode == 'application-model':
            vm['model_access'] = dict(provider='openai', scope='attempt',
                                      upstream_sha256=hashlib.sha256(cfg['model_base_url'].encode()).hexdigest())
        if proof is not None:
            vm['proof'] = proof
        data, status = artifact(seal(vm, files), files)
        status.update(identity)
        if proof is None or mode == 'lost-second' or mode == 'lost-result' and proof.get('fixture') == 'review-c1':
            assert 'checkpoint' not in cfg
            saved = receipt.with_name(job)
            if os.environ.get('PACKAGE_TEST_BREAK') == 'provision':
                status.update(stage='failed', error='vm_execution_failed', audit=dict(
                    failure_stage='provision', machine_deleted=True, cleanup_verified=True,
                    eval_count=0, execution_excluded=True, account_start_credited=True))
            saved.write_text(json.dumps(status))
            saved.with_suffix('.tgz').write_bytes(data)
            if os.environ.get('PACKAGE_TEST_BREAK') == 'lost-status' and attempt == 2:
                saved.with_suffix('.lost').touch()
        if mode == 'detached':
            receipt.write_text(json.dumps(status))
            receipt.with_suffix('.tgz').write_bytes(data)
            raise TimeoutError()
        return {'job': job}
    assert method == 'GET'
    if route == '/v1/jobs/'+job+'/result':
        return data
    assert route == '/v1/jobs/'+job
    return dict(status, stage='run') if mode == 'application-model' and not handed_off else status


client.request = send
if sys.argv[1] == '--reconcile-attempt':
    print(json.dumps(client.reconcile_attempt(Path(sys.argv[2]), recover=sys.argv[3] == 'recover')))
    sys.exit(0)
if mode == 'application-model':
    client.time.sleep = lambda _: None
client.main()
if mode == 'nonzero':
    sys.exit(9)  # Even after valid results have been published, fail the call.
