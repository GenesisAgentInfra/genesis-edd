"""Offline synthetic Cloud client tests; these are not real cloud acceptance."""
import base64
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('hosted_client', ROOT/'src/hosted_client.py')
client = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(client)
VECTOR = json.loads((ROOT/'tests/fixtures/cloud-job-protocol-v1.json').read_text())
PAYLOAD = base64.b64decode(VECTOR['request']['body_base64'])
BINDINGS = json.loads(VECTOR['request']['headers']['X-Genesis-Service-Bindings'])
JOB = '1'*32
RUNNER = ('https://synthetic.invalid', 'synthetic-ticket-never-uploaded')


def options(mode='eval'):
    return dict(mode=mode, source='cloud', runtime='instabox', service_bindings=copy.deepcopy(BINDINGS), upload_authorized=True)


def status(mode='eval', **changes):
    row = dict(job=JOB, mode=mode, source='cloud', runtime='instabox', input_sha256=hashlib.sha256(PAYLOAD).hexdigest(),
               service_bindings=copy.deepcopy(BINDINGS), stage='complete', error=None, audit={})
    row.update(changes)
    return row


def vm_receipt(mode='eval', **changes):
    value = {k: status(mode)[k] for k in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings')}
    value.update(runtime_ready=mode == 'check', eval_count=0 if mode == 'check' else 1)
    if mode == 'check':
        value['check_steps'] = copy.deepcopy(VECTOR['vm_receipt_example']['check_steps'])
    else:
        value['harbor_exit'] = 0
    value.update(changes)
    return seal(value)


def payload_digest(files):
    manifest = [dict(path=name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
                for name, data in sorted(files.items())]
    raw = json.dumps(manifest, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
    return hashlib.sha256(raw).hexdigest()


def seal(value, files=None):
    value = {k:v for k,v in value.items() if k != 'result_sha256'}
    return dict(value, result_sha256=payload_digest(files or {}))


def artifact(receipt, files=None, name='instabox.json', duplicate=False, raw_receipt=None):
    files = files or {}
    output = io.BytesIO()
    receipt_raw = json.dumps(receipt, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode() if raw_receipt is None else raw_receipt
    with client.tarfile.open(fileobj=output, mode='w:gz') as tar:
        entries = [(name, receipt_raw)]
        if duplicate:
            entries += entries
        entries += list(files.items())
        for entry_name, entry_data in entries:
            member = client.tarfile.TarInfo(entry_name)
            member.size = len(entry_data)
            tar.addfile(member, io.BytesIO(entry_data))
    data = output.getvalue()
    audit = dict(result_sha256=hashlib.sha256(data).hexdigest(), vm_receipt_sha256=hashlib.sha256(receipt_raw).hexdigest(),
                 receipt_path='instabox.json', machine_deleted=True, cleanup_verified=True, eval_count=receipt.get('eval_count'),
                 runtime_ready=receipt.get('runtime_ready'))
    if 'check_steps' in receipt:
        audit['check_steps'] = receipt['check_steps']
    return data, status(receipt.get('mode', 'eval'), audit=audit)


class RecoveryTransportTests(unittest.TestCase):
    def test_known_job_status_and_result_reconnect_with_one_timeout_budget(self):
        data, outer = artifact(vm_receipt())
        for suffix, value in [('', outer), ('/result', data)]:
            path = '/v1/jobs/'+JOB+suffix
            with self.subTest(path=path), patch.object(client, 'build_opener') as opener, \
                    patch.object(client.time, 'monotonic') as now, patch.object(client.time, 'sleep') as sleep:
                now.return_value = 100
                def pause(seconds):
                    now.return_value += seconds
                sleep.side_effect = pause
                short = io.BytesIO(b'partial')
                short.headers = {'Content-Length': '256'}
                complete = io.BytesIO(data if suffix else json.dumps(outer).encode())
                complete.headers = {}
                transport = opener.return_value.open
                transport.side_effect = [
                    client.URLError(OSError(client.errno.ENETUNREACH, 'private')),
                    client.HTTPError(RUNNER[0]+path, 408, 'private', {}, None),
                    client.HTTPError(RUNNER[0]+path, 429, 'private', {'Retry-After': '3'}, None),
                    short, complete]
                self.assertEqual(client.request('GET', path, runner=RUNNER, timeout=10), value)
                self.assertEqual([c.args[0] for c in sleep.call_args_list], [0.5, 1, 3, 4])
                self.assertEqual([c.kwargs['timeout'] for c in transport.call_args_list], [10, 9.5, 8.5, 5.5, 1.5])
                for call in transport.call_args_list:
                    req = call.args[0]
                    self.assertEqual((req.method, req.full_url, req.data), ('GET', RUNNER[0]+path, None))

    def test_known_job_outages_are_bounded_and_do_not_expand_other_retries(self):
        route = '/v1/jobs/'+JOB
        for method, path, failure, timeout, attempts in [
                ('GET', route, client.SSLEOFError(), 60, 5),
                ('GET', route+'/result', TimeoutError(), 0.4, 1),
                ('GET', route, client.HTTPError('', 503, '', {'Retry-After': '30'}, None), 10, 1),
                ('GET', route, client.HTTPError('', 401, '', {}, None), 60, 1),
                ('GET', route+'/result', client.HTTPError('', 404, '', {}, None), 60, 1),
                ('GET', route+'/model-key', client.HTTPError('', 408, '', {}, None), 60, 1),
                ('GET', client.RECOVERY, client.SSLEOFError(), 6, 3),
                ('POST', client.GUARDED, client.HTTPError('', 408, '', {}, None), 60, 1),
                ('POST', route+'/model-key', client.SSLEOFError(), 60, 1),
                ('DELETE', route, client.SSLEOFError(), 60, 1)]:
            with self.subTest(method=method, path=path), patch.object(client, 'build_opener') as opener, \
                    patch.object(client.time, 'sleep') as sleep:
                opener.return_value.open.side_effect = failure
                with self.assertRaises(client.RunnerTransportError) as raised:
                    client.request(method, path, runner=RUNNER, timeout=timeout)
                self.assertEqual(opener.return_value.open.call_count, attempts)
                self.assertEqual(sleep.call_count, attempts-1)
                if path == client.GUARDED:
                    self.assertFalse(raised.exception.transient)

    def test_real_header_transport_waits_for_a_bound_job_before_model_callback(self):
        key = 'g1.100000.'+'a'*32+'.'+'b'*64
        fingerprint = hashlib.sha256(json.dumps(dict(client.cloud_options(options()),
            input_sha256=hashlib.sha256(PAYLOAD).hexdigest()), sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        def response(data):
            raw = json.dumps(data).encode()
            stream = io.BytesIO(raw)
            stream.headers = {'Content-Length':str(len(raw))}
            return stream
        for outcome in ('accepted', 'pending', 'wrong_digest', 'wrong_fingerprint', 'wrong_job', 'stale'):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as folder, \
                    patch.object(client, 'build_opener') as opener, patch.object(client.time, 'sleep'):
                sent, callbacks = [], []
                def transport(req, timeout):
                    self.assertNotIn(key, req.full_url)
                    path = req.full_url[len(RUNNER[0]):]
                    headers = dict((name.lower(), value) for name, value in req.header_items())
                    if path == client.RECOVERY:
                        self.assertEqual(req.method, 'GET')
                        self.assertIsNone(req.data)
                        self.assertEqual(headers['x-genesis-fingerprint'], fingerprint)
                        data = dict(format='genesis.recovery/1', fingerprint=fingerprint)
                        if not sent:
                            return response(dict(data, key=key))
                        self.assertEqual(headers['idempotency-key'], key)
                        data.update(request_sha256=hashlib.sha256(key.encode()).hexdigest(), status='pending')
                        if outcome == 'accepted' or outcome == 'wrong_job':
                            data.update(status='accepted', job=JOB)
                        elif outcome == 'wrong_digest':
                            data.update(request_sha256='a'*64)
                        elif outcome == 'wrong_fingerprint':
                            data.update(fingerprint='c'*64)
                        elif outcome == 'stale':
                            data.update(status='expired', job=JOB)
                        return response(data)
                    if req.method == 'POST':
                        self.assertEqual(path, client.GUARDED)
                        self.assertEqual(key, client.read_cloud_state(Path(folder)/'job.json')['idempotency_key'])
                        sent.append((headers['idempotency-key'], req.data))
                        if len(sent) == 1:
                            raise client.SSLEOFError()
                        return response({'job': JOB})
                    self.assertEqual(path, '/v1/jobs/'+JOB)
                    self.assertNotIn('idempotency-key', headers)
                    if outcome == 'wrong_job':
                        return response(status(stage='run', job='f'*32))
                    return response(status(stage='run' if not callbacks else 'complete'))
                opener.return_value.open.side_effect = transport
                def submit():
                    return client.cloud_job(PAYLOAD, options(), folder, runner=RUNNER, on_status=callbacks.append)
                if outcome in ('accepted', 'pending'):
                    self.assertEqual(submit()['stage'], 'complete')
                    self.assertEqual([row['stage'] for row in callbacks], ['run', 'complete'])
                else:
                    with self.assertRaises(client.CloudJobBlocked):
                        submit()
                    self.assertFalse(callbacks)
                self.assertEqual(sent, [(key, PAYLOAD)] * (2 if outcome == 'pending' else 1))

    def test_preflight_without_runner_and_missing_recovery_files_never_upload(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(client, 'request', side_effect=TimeoutError()) as send:
            with self.assertRaisesRegex(client.CloudJobBlocked, 'runner_preflight_unavailable'):
                client.cloud_job(PAYLOAD, options(), folder, runner=RUNNER)
            self.assertEqual(send.call_args.args, ('GET', client.RECOVERY))
            self.assertFalse(client.reconcile_attempt(Path(folder), runner=RUNNER)['accepted'])
            with self.assertRaisesRegex(client.CloudJobBlocked, 'known_job_required'):
                client.cloud_job(PAYLOAD, dict(options(), job=JOB), Path(folder)/'lost', runner=RUNNER)
            self.assertEqual(send.call_count, 1)


class ClientTests(unittest.TestCase):
    def test_distinct_harbor_job_roots_for_isolated_attempts(self):
        with tempfile.TemporaryDirectory() as tmp:
            logs = Path(tmp)
            for n in (1, 2, 2):
                staged = logs/'staged'
                trial = staged/('trial-'+str(n))
                trial.mkdir(parents=True)
                (trial/'result.json').write_text('trial '+str(n))
                (staged/'result.json').write_text('job '+str(n))
                target = logs/('attempt-'+str(n))
                client.publish_cloud_attempt(staged, logs, target, 2)
                self.assertEqual((target/'harbor-job/result.json').read_text(), 'job '+str(n))
            self.assertEqual(sorted(p.name for p in (logs/'harbor').iterdir()), ['trial-1','trial-2'])
            (staged/'result.json').write_text('different')
            with self.assertRaises(client.CloudJobBlocked):
                client.publish_cloud_attempt(staged, logs, target, 2)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.target = Path(self.temp.name)/'attempt'
        # Existing single-POST protocol vectors emulate pre-upgrade runners.
        legacy = patch.object(client, 'new_recovery_key', side_effect=lambda *a: os.urandom(16).hex())
        legacy.start()
        self.addCleanup(legacy.stop)

    def run_job(self, send, opts=None, payload=PAYLOAD, runner=RUNNER):
        return client.cloud_job(payload, opts or options(), self.target, services=['gitlab'], runner=runner, send=send, pause=lambda _: None)

    def test_fixture_and_all_modes_use_the_same_bound_headers(self):
        self.assertEqual(hashlib.sha256(PAYLOAD).hexdigest(), VECTOR['request']['input_sha256'])
        for mode in ('verify', 'check', 'eval'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                self.target = Path(folder)
                calls = []
                def send(method, route, body=None, **kwargs):
                    calls.append((method, route, body, kwargs))
                    return {'job': JOB} if method == 'POST' else status(mode)
                self.assertEqual(self.run_job(send, options(mode))['mode'], mode)
                self.assertEqual([x[:2] for x in calls], [('POST', '/v1/jobs'), ('GET', '/v1/jobs/'+JOB)])
                headers = calls[0][3]['metadata']
                self.assertEqual(headers['X-Genesis-Mode'], mode)
                self.assertEqual(headers['X-Genesis-Source'], 'cloud')
                self.assertEqual(headers['X-Genesis-Runtime'], 'instabox')
                self.assertEqual(json.loads(headers['X-Genesis-Service-Bindings']), BINDINGS)
                self.assertEqual(calls[0][2], PAYLOAD)

    def test_lost_post_reply_persists_unknown_and_cannot_post_again(self):
        calls = []
        def send(*args, **kwargs):
            calls.append(args[:2])
            raise TimeoutError('private provider diagnostics')
        for _ in range(2):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'outcome_unknown'):
                self.run_job(send)
        self.assertEqual(calls, [('POST', '/v1/jobs'), ('GET', client.RECOVERY), ('GET', client.RECOVERY)])
        raw = (self.target/'job.json').read_text()
        self.assertEqual(json.loads(raw)['state'], 'outcome_unknown')
        self.assertNotIn(RUNNER[1], raw)
        self.assertNotIn('private provider diagnostics', raw)
        self.assertNotIn(VECTOR['request']['body_base64'], raw)

    def test_hourly_limit_is_an_explicit_durable_rejection_only_for_exact_runner_error(self):
        exact = b'{"error":"self_service_hourly_limit"}'
        for n, body in enumerate([exact, b'proxy', b'{"error":"busy"}', exact + b' ' * 1025,
                                  b'{"error":"busy","error":"self_service_hourly_limit"}', exact]):
            self.target = self.target.parent/str(n)
            headers = {'Content-Length': str(len(body) + int(n == 5))}
            error = client.HTTPError('https://synthetic.invalid/v1/jobs', 429, 'private', headers, io.BytesIO(body))
            with patch.object(client, 'build_opener') as opener:
                opener.return_value.open.side_effect = error
                for _ in range(2):
                    with self.assertRaisesRegex(client.CloudJobBlocked, 'outcome_unknown' if n else 'self_service_hourly_limit'):
                        self.run_job(client.request)
                self.assertEqual(opener.return_value.open.call_count, 3 if n else 1)
                self.assertEqual(sum(c.args[0].method == 'POST' for c in opener.return_value.open.call_args_list), 1)
            row = json.loads((self.target/'job.json').read_text())
            self.assertEqual(row['state'], 'outcome_unknown' if n else 'rejected')
            self.assertNotIn('private', str(row))

    def test_crash_before_post_stays_unknown(self):
        original = client.save_cloud_state
        def crash(file, row):
            original(file, row)
            raise KeyboardInterrupt()
        with patch.object(client, 'save_cloud_state', side_effect=crash), self.assertRaises(KeyboardInterrupt):
            self.run_job(lambda *a, **k: self.fail('no POST before durable state'))
        with self.assertRaisesRegex(client.CloudJobBlocked, 'outcome_unknown'):
            self.run_job(lambda method, *a, **k: self.assertEqual(method, 'GET'))

    def test_known_id_after_disconnect_resumes_only_get_even_after_complete(self):
        calls = []
        def first(method, route, *args, **kwargs):
            calls.append((method, route))
            if method == 'POST':
                return {'job': JOB}
            raise ConnectionResetError()
        with self.assertRaisesRegex(client.CloudJobBlocked, 'status_unavailable'):
            self.run_job(first)
        def resume(method, route, *args, **kwargs):
            calls.append((method, route))
            return status()
        self.run_job(resume)
        self.run_job(resume)
        self.assertEqual([x[0] for x in calls], ['POST', 'GET', 'GET', 'GET'])
        self.assertEqual(json.loads((self.target/'job.json').read_text())['job'], JOB)

    def test_payload_free_resume_requires_known_job_and_exact_input_identity(self):
        opts = dict(options(), input_sha256=hashlib.sha256(PAYLOAD).hexdigest())
        with self.assertRaisesRegex(client.CloudJobBlocked, 'known_job_required'):
            client.cloud_job(None, opts, self.target, runner=RUNNER, send=lambda *a, **k: self.fail('resume never posts'))
        self.run_job(lambda method, *a, **k: {'job': JOB} if method == 'POST' else status())
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            return status()
        client.cloud_job(None, opts, self.target, runner=RUNNER, send=send)
        self.assertEqual(calls, [('GET', '/v1/jobs/'+JOB)])
        with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
            client.cloud_job(None, dict(opts, input_sha256='f'*64), self.target, runner=RUNNER, send=send)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
            client.cloud_job(None, dict(opts, job='f'*32), self.target, runner=RUNNER, send=send)

    def test_all_modes_reject_missing_and_drifted_receipt_bindings(self):
        for mode in ('verify', 'check', 'eval'):
            for key in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings'):
                with self.subTest(mode=mode, key=key), tempfile.TemporaryDirectory() as folder:
                    self.target = Path(folder)
                    row = status(mode)
                    row[key] = {} if key == 'service_bindings' else 'wrong'
                    calls = []
                    def send(method, route, *args, **kwargs):
                        calls.append(method)
                        return {'job': JOB} if method == 'POST' else row
                    with self.assertRaisesRegex(client.CloudJobBlocked, 'receipt_binding_mismatch'):
                        self.run_job(send, options(mode))
                    self.assertEqual(calls, ['POST', 'GET'])

        for key, wrong in [('mode', 'trial'), ('source', 'local'), ('runtime', 'docker'),
                           ('input_sha256', 'invalid'), ('job', 'invalid'), ('service_bindings', {'gitlab': {'kind': 'custom'}})]:
            # Even matching unsupported identities are not an acceptable proof.
            expected = {k:status()[k] for k in ('job','mode','source','runtime','input_sha256','service_bindings')}
            expected[key] = wrong
            with self.subTest(matching_unsupported=key), self.assertRaises(client.CloudJobBlocked):
                client.cloud_receipt(dict(expected, stage='complete'), expected)

    def test_input_mode_binding_origin_or_ticket_change_does_not_submit(self):
        self.run_job(lambda method, *a, **k: {'job': JOB} if method == 'POST' else status())
        variants = [dict(payload=b'different'), dict(opts=options('verify')),
                    dict(runner=('https://other.invalid', RUNNER[1])), dict(runner=(RUNNER[0], 'rotated-synthetic-ticket'))]
        drift = options()
        drift['service_bindings']['gitlab']['capability_sha256'] = 'b'*64
        variants.append(dict(opts=drift))
        for kwargs in variants:
            with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
                self.run_job(lambda *a, **k: self.fail('changed identity must not send'), **kwargs)

    def test_denied_upload_is_blocked_before_reading_access_or_creating_state(self):
        denied = options()
        denied['upload_authorized'] = False
        with patch.object(client, 'access', side_effect=AssertionError('access read')):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'upload_not_authorized'):
                client.cloud_job(PAYLOAD, denied, self.target, services=['gitlab'])
        self.assertFalse(self.target.exists())

    def test_unknown_or_incomplete_metadata_and_custom_official_binding_block(self):
        for changes in [dict(mode='trial'), dict(source='local'), dict(runtime='docker'), dict(service_bindings={}),
                        dict(service_bindings={'gitlab': {'kind': 'custom'}})]:
            with self.subTest(changes=changes), self.assertRaises(client.CloudJobBlocked):
                self.run_job(lambda *a, **k: self.fail('invalid metadata must not send'), {**options(), **changes})

    def test_null_modern_configuration_never_falls_back_to_legacy(self):
        argv = ['client', 'task', 'kit', self.temp.name, '1', '{"cloud":null}']
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', side_effect=AssertionError('no credential access')), patch.object(client, 'request', side_effect=AssertionError('no legacy POST')):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'metadata_invalid'):
                client.main()

    def test_invalid_proofs_never_read_access_or_start_a_legacy_job(self):
        proof = dict(kind='runtime_probe', context_sha256='b'*64)
        cfg = dict(proof=proof, cloud=options(), services={'gitlab': '127.0.0.2'},
                   desktop=False, steps=1, agent='genesis_runtime:RuntimeAgent')
        bad = [None, False, {}, dict(proof, kind='unknown'), dict(proof, context_sha256='B'*64),
               dict(proof, context_sha256='a'*63), dict(proof, extra=True), dict(proof, steps=[]),
               dict(proof, kind='package_probe', fixture='wrong'), dict(proof, kind='package_patch'),
               dict(proof, kind='package_patch', fixture='negative', steps=[]),
               dict(proof, kind='package_fixture', fixture='good'),
               dict(proof, kind='package_fixture', steps=[]),
               dict(proof, kind='package_fixture', fixture='good', steps=[1])]
        changes = [dict(proof=item) for item in bad] + [
            dict(cloud=options('verify')), dict(cloud=options('check')), dict(cloud=dict(options(), proof=proof)),
            dict(desktop=True), dict(browser_origin='https://example.invalid'), dict(model='x'), dict(model_provider='openai')]
        for opts in [dict(proof=proof)] + [dict(cfg, **change) for change in changes]:
            argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(opts)]
            with self.subTest(opts=opts), patch.object(sys, 'argv', argv), \
                    patch.object(client, 'access', side_effect=AssertionError('no credential access')), \
                    patch.object(client, 'request', side_effect=AssertionError('no HTTP')), \
                    self.assertRaises(client.CloudJobBlocked):
                client.main()

    def test_proof_attempts_persist_bound_bytes_and_recheck_the_cache_on_resume(self):
        root = Path(self.temp.name)
        task, kit = root/'task', root/'kit'
        task.mkdir()
        kit.mkdir()
        (task/'task.toml').write_text('version = "1.0"\n')
        proof = dict(kind='package_fixture', fixture='negative', steps=[], context_sha256='a'*64)
        cfg = dict(proof=proof, cloud=options(), services={'gitlab': '127.0.0.2'},
                   agent='genesis_fixture:FixtureAgent', desktop=False, steps=1)
        jobs = {}
        calls = []

        def send(method, route, body=None, **kwargs):
            calls.append((method, route))
            if method == 'POST':
                with client.tarfile.open(fileobj=io.BytesIO(body), mode='r:gz') as archive:
                    opts = json.load(archive.extractfile('options.json'))
                self.assertEqual(opts, dict(cfg, cloud=client.cloud_options(options())))
                self.assertNotIn('proof', str(kwargs['metadata']).lower())
                job = str(len(jobs)+1)*32
                identity = dict(opts['cloud'], job=job, input_sha256=hashlib.sha256(body).hexdigest())
                files = {'harbor/trial-'+job+'/result.json': b'{"verifier_result":{"rewards":{"reward":0}}}',
                         'harbor/result.json': json.dumps(dict(job=job)).encode()}
                vm = seal(dict(vm_receipt(), **identity, proof=opts['proof']), files)
                data, outer = artifact(vm, files)
                jobs[job] = (data, dict(outer, **identity), identity, vm)
                return {'job': job}
            self.assertEqual(method, 'GET')
            return jobs[route.split('/')[3]][0 if route.endswith('/result') else 1]

        def run():
            argv = ['client', str(task), str(kit), str(root), '2', json.dumps(cfg)]
            with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), \
                    patch.object(client, 'request', side_effect=send):
                client.main()

        run()
        run()
        for n, (data, outer, identity, vm) in enumerate(jobs.values(), 1):
            folder = root/('attempt-'+str(n))
            state = json.loads((folder/'job.json').read_bytes())
            self.assertEqual(dict(state['identity'], job=state['job']), identity)
            self.assertEqual(json.loads((folder/'receipt.json').read_bytes()), outer)
            self.assertEqual((folder/'result.tgz').read_bytes(), data)
            self.assertEqual(json.loads((folder/'remote/instabox.json').read_bytes()), vm)
            self.assertEqual(client.cloud_result(data, outer, identity, proof), vm)
            self.assertEqual(json.loads((folder/'harbor-job/result.json').read_bytes())['job'], state['job'])
        self.assertEqual(len(jobs), 2)
        (root/'attempt-1/result.tgz').write_bytes(jobs['2'*32][0])
        with self.assertRaisesRegex(client.CloudJobBlocked, 'result_digest_mismatch'):
            run()
        proof['context_sha256'] = 'c'*64
        with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
            run()
        self.assertEqual(sum(method == 'POST' for method, _ in calls), 2)
        self.assertEqual(sum(route.endswith('/result') for _, route in calls), 2)

    def test_proof_recovery_uses_only_local_expectations_after_interrupted_result(self):
        root = Path(self.temp.name)
        task, kit = root/'task', root/'kit'
        task.mkdir()
        kit.mkdir()
        proof = dict(kind='package_fixture', fixture='negative', steps=['one', 'two'], context_sha256='a'*64)
        cfg = dict(proof=proof, cloud=options(), services={'gitlab': '127.0.0.2'},
                   agent='genesis_fixture:FixtureAgent', desktop=False, steps=2)
        digest = hashlib.sha256(client.bundle(task, kit, cfg)).hexdigest()
        folder = root/'attempt-1'
        ledger, cache = folder/'job.json', folder/'result.tgz'
        files = {'harbor/trial/result.json': b'{"verifier_result":{"rewards":{"reward":0}}}'}
        def result(echo):
            vm = seal(vm_receipt(input_sha256=digest, proof=echo), files)
            data, outer = artifact(vm, files)
            # Even a matching status and VM echo cannot define our expectation.
            return data, dict(outer, input_sha256=digest, proof=echo)
        data, remote = result(proof)
        calls = []
        def send(method, route, body=None, **kwargs):
            calls.append((method, route))
            if method == 'POST':
                self.assertEqual(client.read_cloud_state(ledger)['expected_proof'], proof)
                self.assertEqual(hashlib.sha256(body).hexdigest(), digest)
                return {'job': JOB}
            self.assertEqual(method, 'GET')
            if route.endswith('/result'):
                if len(calls) == 3:
                    raise TimeoutError('private')
                return data
            return remote
        def run(opts):
            argv = ['client', str(task), str(kit), str(root), '1', json.dumps(opts)]
            with patch.object(sys, 'argv', argv):
                client.main()
        def recover():
            original = ledger.read_bytes()
            report = client.reconcile_attempt(folder, recover=True, runner=RUNNER)
            self.assertEqual(ledger.read_bytes(), original)
            self.assertNotIn('expected_proof', report)
            return report['result']
        with patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'request', side_effect=send):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'result_unavailable'):
                run(cfg)
            state = client.read_cloud_state(ledger)
            self.assertEqual((state['state'], state['error'], state['receipt']['stage']),
                             ('blocked', 'result_unavailable', 'complete'))
            self.assertFalse(cache.exists())
            data, remote = result(dict(proof, steps=['two', 'one']))
            self.assertEqual(recover(), 'vm_proof_mismatch')
            self.assertFalse(cache.exists())
            data, remote = result(proof)
            remote['audit']['cleanup_verified'] = False
            self.assertEqual(recover(), 'machine_cleanup_unverified')
            self.assertFalse(cache.exists())
            remote['audit']['cleanup_verified'] = True
            self.assertEqual(recover(), 'verified_cache')
            self.assertEqual(cache.read_bytes(), data)
            self.assertFalse((root/'harbor').exists())
            requests = len(calls)
            client.save_cloud_state(ledger, dict(state, expected_proof=dict(proof, fixture='changed')))
            with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
                run(cfg)
            client.save_cloud_state(ledger, dict(state, expected_proof=None))
            with self.assertRaisesRegex(client.CloudJobBlocked, 'proof_invalid'):
                recover()
            self.assertEqual(len(calls), requests)

            # No trust-on-first-use for older attempts. Recreate the exact
            # original bundle through Check, without starting another job.
            cache.unlink()
            del state['expected_proof']
            client.save_cloud_state(ledger, state)
            self.assertEqual(recover(), 'proof_required')
            self.assertFalse(cache.exists())
            resume = dict(cfg, recover_jobs={'attempt-1': JOB})
            with self.assertRaisesRegex(client.CloudJobBlocked, 'job_binding_mismatch'):
                run(dict(resume, proof=dict(proof, fixture='changed')))
            run(resume)
            self.assertEqual(client.read_cloud_state(ledger)['expected_proof'], proof)
            self.assertEqual(client.read_cloud_state(ledger)['state'], 'complete')
            self.assertEqual((root/'harbor/trial/result.json').read_bytes(), files['harbor/trial/result.json'])
            self.assertEqual(sum(method == 'POST' for method, _ in calls), 1)

    def test_running_client_has_a_single_submit_lock(self):
        def send(method, *a, **k):
            if method == 'POST':
                with self.assertRaisesRegex(client.CloudJobBlocked, 'job_busy'):
                    self.run_job(lambda *a, **k: self.fail('second client must not send'))
                return {'job': JOB}
            return status()
        self.run_job(send)

    def test_read_only_resume_of_remote_blocked_status(self):
        calls = []
        def send(method, *a, **k):
            calls.append(method)
            return {'job': JOB} if method == 'POST' else status(stage='blocked', error='job_interrupted')
        self.assertEqual(self.run_job(send)['stage'], 'blocked')
        self.assertEqual(self.run_job(send)['error'], 'job_interrupted')
        self.assertEqual(calls, ['POST', 'GET', 'GET'])

    def test_packed_job_modes_validate_artifacts_and_recover_with_one_post(self):
        for mode in ('verify', 'check', 'eval'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                target = Path(folder)
                (target/'input.tgz').write_bytes(PAYLOAD)
                manifest = {**options(mode), 'input_sha256': hashlib.sha256(PAYLOAD).hexdigest()}
                if mode == 'verify':
                    data, row = None, status(mode, audit=dict(execution='archive_verify_only', runtime_ready=False, eval_count=0))
                else:
                    data, row = artifact(vm_receipt(mode))
                calls = []
                def send(method, route, *args, **kwargs):
                    calls.append((method, route))
                    if method == 'POST':
                        self.assertEqual(args[0], PAYLOAD)
                        return {'job': JOB}
                    return data if route.endswith('/result') else row
                with patch.object(client, 'request', side_effect=send):
                    result = client.packed_job(target, manifest, runner=RUNNER)
                    self.assertEqual(result, client.packed_job(target, manifest, runner=RUNNER, resume=True))
                self.assertEqual(result['runtime_ready'], mode == 'check')
                self.assertEqual(result['eval_eligible'], mode == 'eval')
                self.assertIsNone(result['verdict'])
                self.assertEqual(sum(method == 'POST' for method, _ in calls), 1)
                self.assertEqual(sum(route.endswith('/result') for _, route in calls), int(mode != 'verify'))

    def test_delayed_offer_then_one_handoff_even_after_restart(self):
        self.target.mkdir()
        digest = status()['input_sha256']
        local = dict(source='prompt', node='node', repo='synthetic')
        calls = []
        def send(method, route, body=None, **kwargs):
            self.assertEqual(route, '/v1/jobs/'+JOB+'/model-key')
            calls.append(method)
            if method == 'GET':
                self.assertFalse((self.target/'model-key.json').exists())
                return {} if len(calls) < 3 else dict(public_key='test', payload_sha256=digest)
            self.assertNotIn(b'FAKE-INPUT', body)
            self.assertEqual(client.read_cloud_state(self.target/'model-key.json')['state'], 'submitting')
            return {'accepted': True}
        with patch.object(client, 'request', side_effect=send), patch.object(client.subprocess, 'run') as wrap:
            wrap.return_value.returncode = 0
            wrap.return_value.stdout = b'a'*512
            for want in (None, None, True, True):
                self.assertIs(client.model_handoff(self.target, JOB, digest, 'openai', local, RUNNER, b'FAKE-INPUT'), want)
            self.assertEqual(calls, ['GET', 'GET', 'GET', 'POST'])
            self.assertEqual(wrap.call_count, 1)
            self.assertNotIn('FAKE-INPUT', str(wrap.call_args.args))
            self.assertTrue(wrap.call_args.kwargs['input'].endswith(b'\0FAKE-INPUT'))
            self.assertNotIn('OPENAI_API_KEY', wrap.call_args.kwargs['env'])
            self.assertNotIn('FAKE-INPUT', (self.target/'model-key.json').read_text())

    def test_lost_model_post_and_legacy_markers_never_resend(self):
        self.target.mkdir()
        def lost(*a, before_post, **kw):
            before_post()
            raise TimeoutError('private')
        with patch.object(client, 'submit_model_key', side_effect=lost) as send:
            def step():
                return client.model_handoff(self.target, JOB, 'a'*64, 'openai', {}, RUNNER)
            self.assertFalse(step())
            marker = self.target/'model-key.json'
            self.assertEqual(client.read_cloud_state(marker)['state'], 'outcome_unknown')
            self.assertFalse(step())
            for saved in ('submitting', 'unavailable', 'accepted'):
                client.save_cloud_state(marker, dict(format='genesis.cloud-job/1', state=saved))
                self.assertEqual(step(), saved == 'accepted')
            self.assertEqual(send.call_count, 1)

    def test_eof_read_retries_do_not_extend_to_writes(self):
        for method, route, count in [('GET', '/healthz', 3), ('GET', '/v1/jobs/'+JOB+'/model-key', 3),
                                      ('POST', '/v1/jobs', 1), ('POST', '/v1/jobs/'+JOB+'/model-key', 1)]:
            with patch.object(client, 'build_opener') as opener, patch.object(client.time, 'sleep'):
                opener.return_value.open.side_effect = client.SSLEOFError()
                with self.assertRaises(client.RunnerTransportError):
                    client.request(method, route, runner=RUNNER)
                self.assertEqual(opener.return_value.open.call_count, count)

    def test_preflight_failure_is_not_an_unknown_post(self):
        argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(dict(model_provider='openai', cloud=options(), services={'gitlab':'127.0.0.2'}))]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'request', side_effect=client.RunnerTransportError('private')) as send:
            with self.assertRaisesRegex(client.CloudJobBlocked, 'runner_preflight_unavailable'):
                client.main()
        self.assertEqual(send.call_count, 1)
        self.assertEqual(send.call_args.args, ('GET', '/healthz'))
        self.assertEqual(json.loads((Path(self.temp.name)/'preflight.json').read_text()), dict(stage='health', error='runner_preflight_unavailable'))
        self.assertFalse((Path(self.temp.name)/'attempt-1').exists())

    def test_blocked_before_offer_keeps_receipt_and_stops_remaining_attempts(self):
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            if route == '/healthz':
                return {'model_key':'rsa-oaep-sha256-v1'}
            if method == 'POST':
                return {'job': JOB}
            if route.endswith('/model-key'):
                return {}
            return status(stage='run' if len(calls) == 3 else 'blocked', error='vm_execution_failed', audit=dict(machine_deleted=True))
        argv = ['client', 'task', 'kit', self.temp.name, '3', json.dumps(dict(model_provider='openai', cloud=options(), services={'gitlab':'127.0.0.2'})), json.dumps({'source':'environment'})]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send), patch.object(client.time, 'sleep'):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'model_handoff_incomplete'):
                client.main()
        self.assertEqual([m for m, _ in calls], ['GET', 'POST', 'GET', 'GET', 'GET'])
        receipt = json.loads((Path(self.temp.name)/'attempt-1'/'receipt.json').read_text())
        self.assertTrue(receipt['audit']['machine_deleted'])

    def test_run_reconciliation_get_only_cached_bound_no_ledger_changes(self):
        data, remote = artifact(vm_receipt())
        self.run_job(lambda method, *a, **k: {'job':JOB} if method == 'POST' else status(stage='blocked'))
        original = (self.target/'job.json').read_bytes()
        calls = []
        def send(method, route, **kw):
            self.assertEqual(method, 'GET')
            calls.append(route)
            return data if route.endswith('/result') else remote
        with patch.object(client, 'request', side_effect=send):
            read = lambda **kw: client.reconcile_attempt(self.target, runner=RUNNER, **kw)
            self.assertEqual(client.reconcile_attempt(self.target, runner=(RUNNER[0], 'other'))['status'], 'job_binding_mismatch')
            self.assertEqual(calls, [])
            self.assertEqual(read()['status'], 'complete')
            self.assertFalse((self.target/'result.tgz').exists())
            remote['input_sha256'] = '0'*64
            self.assertEqual(read(recover=True)['status'], 'receipt_binding_mismatch')
            remote.update(input_sha256=status()['input_sha256'], stage='blocked', error='vm_execution_failed', private='hidden')
            remote['audit'].update(failure_stage='run', model_handoff='consumed')
            report = read(recover=True)
            self.assertEqual(report['failure_stage'], 'run')
            self.assertEqual(report['remote_model_handoff'], 'consumed')
            self.assertNotIn('cost_usd', report)
            self.assertTrue(report['machine_deleted'] and report['cleanup_verified'])
            self.assertEqual(report['error'], 'vm_execution_failed')
            self.assertNotIn('hidden', str(report))
            remote.update(stage='complete', error=None)
            raw = data
            data = b'bad'
            self.assertEqual(read(recover=True)['result'], 'result_digest_mismatch')
            data = raw
            for _ in range(2):
                self.assertEqual(read(recover=True)['result'], 'verified_cache')
            self.assertEqual((self.target/'result.tgz').read_bytes(), data)
            self.assertEqual(sum(route.endswith('/result') for route in calls), 2)
        self.assertEqual((self.target/'job.json').read_bytes(), original)

    def test_reconciliation_without_id_only_looks_up_saved_keys(self):
        with self.assertRaises(client.CloudJobBlocked):
            self.run_job(lambda *a, **kw: None)
        with patch.object(client, 'request') as send, patch.object(client, 'access') as access:
            self.assertEqual(client.reconcile_attempt(self.target, runner=RUNNER, recover=True)['status'], 'outcome_unknown')
            self.assertEqual(send.call_args.args, ('GET', client.RECOVERY))
            send.reset_mock()
            row = client.read_cloud_state(self.target/'job.json')
            del row['idempotency_key']
            client.save_cloud_state(self.target/'job.json', row)
            self.assertEqual(client.reconcile_attempt(self.target)['status'], 'outcome_unknown')
            self.assertEqual(client.reconcile_attempt(self.target/'missing')['status'], 'job_record_missing')
            send.assert_not_called()
            access.assert_not_called()

    def test_main_verify_never_fetches_result_or_deletes_or_claims_runtime_ready(self):
        for mode in ('verify',):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                calls = []
                def send(method, route, *a, **k):
                    calls.append((method, route))
                    return {'job': JOB} if method == 'POST' else status(mode, audit=dict(eval_count=0, runtime_ready=False))
                output = io.StringIO()
                argv = ['client', 'task', 'kit', folder, '1', json.dumps(dict(cloud=options(mode), services={'gitlab': '127.0.0.2'}))]
                with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send), patch.object(sys, 'stdout', output):
                    client.main()
                    client.main()
                self.assertEqual([x[0] for x in calls], ['POST', 'GET', 'GET'])
                for line in output.getvalue().splitlines():
                    self.assertEqual(json.loads(line), dict(mode=mode, status='complete', runtime_ready=False, eval_eligible=False))

    def test_main_check_downloads_bound_proof_once_and_recovers_without_post_or_eval(self):
        data, row = artifact(vm_receipt('check'))
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            return {'job': JOB} if method == 'POST' else data if route.endswith('/result') else row
        output = io.StringIO()
        argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(dict(cloud=options('check'), services={'gitlab':'127.0.0.2'}))]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send), patch.object(sys, 'stdout', output):
            client.main()
            client.main()
        self.assertEqual(calls, [('POST', '/v1/jobs'), ('GET', '/v1/jobs/'+JOB), ('GET', '/v1/jobs/'+JOB+'/result'), ('GET', '/v1/jobs/'+JOB)])
        self.assertEqual([json.loads(line) for line in output.getvalue().splitlines()],
                         [dict(mode='check', status='complete', runtime_ready=True, eval_eligible=False)]*2)

    def test_check_static_status_is_blocked_and_resumes_only_get(self):
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            return {'job': JOB} if method == 'POST' else status('check', audit=dict(eval_count=0, runtime_ready=True))
        argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(dict(cloud=options('check'), services={'gitlab':'127.0.0.2'}))]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send):
            for _ in range(2):
                with self.assertRaisesRegex(client.CloudJobBlocked, 'result_receipt_missing'):
                    client.main()
        self.assertEqual([method for method, _ in calls], ['POST', 'GET', 'GET'])

    def test_interrupted_result_download_is_query_only_and_leaves_no_partial_cache(self):
        data, row = artifact(vm_receipt('check'))
        expected = {k:row[k] for k in ('job','mode','source','runtime','input_sha256','service_bindings')}
        self.target.mkdir()
        with patch.object(client, 'request', side_effect=ConnectionResetError()):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'result_unavailable'):
                client.cloud_download(row, expected, self.target, RUNNER)
        self.assertFalse((self.target/'result.tgz').exists())
        calls = []
        with patch.object(client, 'request', side_effect=lambda method, route, **kwargs: calls.append((method, route)) or data):
            client.cloud_download(row, expected, self.target, RUNNER)
            client.cloud_download(row, expected, self.target, RUNNER)
        self.assertEqual(calls, [('GET', '/v1/jobs/'+JOB+'/result')])
        self.assertEqual((self.target/'result.tgz').read_bytes(), data)

    def test_eval_resume_keeps_failed_business_result_and_never_posts_or_downloads_twice(self):
        files = {'harbor/trial/result.json': b'{"verifier_result":{"rewards":{"reward":0}}}',
                 'harbor/trial/verifier/check-results.json': b'{"results":[{"id":"business","result":"fail"}]}'}
        data, row = artifact(seal(vm_receipt(), files), files)
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            if method == 'POST':
                return {'job': JOB}
            return data if route.endswith('/result') else row
        argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(dict(cloud=options(), services={'gitlab': '127.0.0.2'}))]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send):
            client.main()
            client.main()
        self.assertEqual(calls, [('POST', '/v1/jobs'), ('GET', '/v1/jobs/'+JOB), ('GET', '/v1/jobs/'+JOB+'/result'), ('GET', '/v1/jobs/'+JOB)])
        self.assertEqual((Path(self.temp.name)/'harbor/trial/verifier/check-results.json').read_bytes(), files['harbor/trial/verifier/check-results.json'])

    def test_terminal_eval_without_result_hash_blocks_before_download(self):
        calls = []
        def send(method, route, *a, **k):
            calls.append((method, route))
            return {'job': JOB} if method == 'POST' else status(audit=dict(machine_deleted=True))
        argv = ['client', 'task', 'kit', self.temp.name, '1', json.dumps(dict(cloud=options(), services={'gitlab': '127.0.0.2'}))]
        with patch.object(sys, 'argv', argv), patch.object(client, 'access', return_value=RUNNER), patch.object(client, 'bundle', return_value=PAYLOAD), patch.object(client, 'request', side_effect=send):
            with self.assertRaisesRegex(client.CloudJobBlocked, 'result_receipt_missing'):
                client.main()
        self.assertEqual(calls, [('POST', '/v1/jobs'), ('GET', '/v1/jobs/'+JOB)])

    def test_catalog_retries_one_transient_read_but_not_authentication(self):
        with patch.object(client, 'build_opener') as opener, patch.object(client.time, 'sleep'):
            open_request = opener.return_value.open
            open_request.side_effect = TimeoutError('private')
            with self.assertRaises(client.RunnerTransportError):
                client.request('GET', '/v1/catalog', runner=RUNNER)
            self.assertEqual(open_request.call_count, 2)
            open_request.reset_mock()
            open_request.side_effect = client.HTTPError('https://example.invalid', 401, 'Unauthorized', {}, None)
            with self.assertRaisesRegex(client.RunnerTransportError, 'HTTP 401'):
                client.request('GET', '/v1/catalog', runner=RUNNER)
            self.assertEqual(open_request.call_count, 1)

    def test_transport_never_retries_a_post_even_with_idempotency_key(self):
        with patch.object(client, 'build_opener') as opener:
            opener.return_value.open.side_effect = TimeoutError('private')
            with self.assertRaises(client.RunnerTransportError):
                client.request('POST', '/v1/jobs', PAYLOAD, runner=RUNNER, metadata={'Idempotency-Key': 'synthetic'})
            self.assertEqual(opener.return_value.open.call_count, 1)

    def test_result_requires_independent_vm_binding_and_exact_result_bytes(self):
        expected = {k: status()[k] for k in ('job', 'mode', 'source', 'runtime', 'input_sha256', 'service_bindings')}
        for key in expected:
            row = vm_receipt()
            del row[key]
            data, outer = artifact(row)
            with self.subTest(key=key), self.assertRaisesRegex(client.CloudJobBlocked, 'vm_receipt_binding_mismatch'):
                client.cloud_result(data, outer, expected)
        vm = vm_receipt()
        valid, outer = artifact(vm)
        self.assertEqual(client.cloud_result(valid, outer, expected), vm)
        changed, changed_outer = artifact(vm, files={'vm.log': b'changed payload'})
        with self.assertRaisesRegex(client.CloudJobBlocked, 'vm_receipt_digest_mismatch'):
            client.cloud_result(changed, changed_outer, expected)
        for exit_code in (False, 1, '0'):
            changed, changed_outer = artifact(vm_receipt(harbor_exit=exit_code))
            with self.subTest(exit_code=exit_code), self.assertRaisesRegex(client.CloudJobBlocked, 'eval_execution_incomplete'):
                client.cloud_result(changed, changed_outer, expected)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'result_digest_mismatch'):
            client.cloud_result(valid+b'changed', outer, expected)
        for kwargs in [dict(name='../instabox.json'), dict(duplicate=True),
                       dict(files={'./instabox.json':b'{}'}), dict(raw_receipt=b'{"job":1,"job":2}')]:
            data, outer = artifact(vm, **kwargs)
            with self.assertRaisesRegex(client.CloudJobBlocked, 'invalid_job_result'):
                client.cloud_result(data, outer, expected)

    def test_runtime_verification_requires_the_same_trial_and_exact_successful_service_checks(self):
        proof = dict(kind='runtime_probe', context_sha256='a'*64)
        expected = dict(client.cloud_options(options()), job=JOB, input_sha256=status()['input_sha256'])
        checks = ['start', 'reply', 'service-gitlab']
        rows = [dict(id=key, result='pass', evidence='ready' if key == 'service-gitlab' else key) for key in checks]
        trial = dict(exception_info=None, verifier_result={'rewards': {'reward': 1}})
        result = 'harbor/one/result.json'
        reward = 'harbor/one/verifier/reward.json'
        report = 'harbor/one/verifier/check-results.json'

        def inspect(files, ok=False):
            raw = {k: json.dumps(v).encode() for k, v in files.items()}
            vm = seal(vm_receipt(proof=proof), raw)
            data, outer = artifact(vm, raw)
            self.assertEqual(client.cloud_result(data, outer, expected, proof), vm)
            if ok:
                self.assertEqual(client.cloud_result(data, outer, expected, proof, checks), vm)
            else:
                with self.assertRaises(client.CloudJobBlocked):
                    client.cloud_result(data, outer, expected, proof, checks)

        good = {report: dict(results=rows), result: trial, reward: dict(reward=1)}
        inspect(good, ok=True)
        inspect({**good, report: dict(results=[dict(rows[-1], evidence='observed'), *rows[:2]])}, ok=True)
        for changes in [dict(exception_info={'exception_type': 'Cancelled'}), dict(step_results=[dict(exception_info={})]),
                        dict(status='failed'), dict(finished_at=None), dict(reward_valid=False),
                        dict(verifier_result=None), dict(verifier_result={'rewards': {'reward': 0}})]:
            with self.subTest(trial=changes):
                inspect({**good, result: dict(trial, **changes)})
        for value in [True, '1', 0, None]:
            with self.subTest(reward=value):
                inspect({**good, reward: dict(reward=value)})
        for invalid in [rows[:-1], rows + [rows[-1]], [rows[0], rows[0], rows[2]],
                        [*rows[:2], dict(rows[-1], id='service-other')],
                        [*rows[:2], dict(rows[-1], result='fail')], [*rows[:2], dict(rows[-1], evidence='route')],
                        [dict(rows[0], blocked='unavailable'), *rows[1:]]]:
            with self.subTest(rows=invalid):
                inspect({**good, report: dict(results=invalid)})
        for member in (reward, report):
            other = good.copy()
            other[member.replace('/one/', '/two/')] = other.pop(member)
            inspect(other)

    def test_check_rejects_every_missing_reordered_failed_or_drifted_step(self):
        expected = {k:status('check')[k] for k in ('job','mode','source','runtime','input_sha256','service_bindings')}
        valid = vm_receipt('check')
        mutations = []
        for index in range(5):
            missing = copy.deepcopy(valid)
            missing['check_steps'].pop(index)
            mutations.append(missing)
            failed = copy.deepcopy(valid)
            failed['check_steps'][index]['status'] = 'failed'
            mutations.append(failed)
        reordered = copy.deepcopy(valid)
        reordered['check_steps'].reverse()
        mutations.append(reordered)
        for index, key, value in [(1,'harbor_version','unrecognized'), (3,'services',[]), (4,'services',[])]:
            changed = copy.deepcopy(valid)
            changed['check_steps'][index][key] = value
            mutations.append(changed)
        for row in mutations:
            data, outer = artifact(row)
            with self.assertRaisesRegex(client.CloudJobBlocked, 'runtime_check_incomplete'):
                client.cloud_result(data, outer, expected)
        for changes in [dict(eval_count=1), dict(eval_count=False), dict(runtime_ready=False), dict(error='synthetic')]:
            data, outer = artifact(vm_receipt('check', **changes))
            with self.assertRaises(client.CloudJobBlocked):
                client.cloud_result(data, outer, expected)

    def test_bound_receipt_hash_cleanup_and_outer_audit_cannot_be_skipped(self):
        vm = vm_receipt('check')
        expected = {k:vm[k] for k in ('job','mode','source','runtime','input_sha256','service_bindings')}
        data, outer = artifact(vm)
        for key, wrong in [('cleanup_verified', False), ('machine_deleted', False), ('vm_receipt_sha256', 'f'*64),
                           ('receipt_path', 'logs/instabox.json'), ('check_steps', []),
                           ('runtime_ready',False), ('eval_count',1), ('mode','eval')]:
            altered = copy.deepcopy(outer)
            altered['audit'][key] = wrong
            with self.subTest(key=key), self.assertRaises(client.CloudJobBlocked):
                client.cloud_result(data, altered, expected)
        broken = dict(vm, result_sha256='f'*64)
        broken_raw = json.dumps(broken, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
        data, outer = artifact(broken, raw_receipt=broken_raw)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'vm_receipt_digest_mismatch'):
            client.cloud_result(data, outer, expected)

    def test_symlinked_or_other_owned_state_is_not_authority_to_resume(self):
        self.target.mkdir()
        outside = Path(self.temp.name)/'outside.json'
        outside.write_text('{}')
        if os.name == 'nt':
            # Windows CI may not grant SeCreateSymbolicLinkPrivilege. A copied
            # file with an inherited ACL must not authorize a resume either.
            (self.target/'job.json').write_text('{"format":"genesis.cloud-job/1"}')
        else:
            (self.target/'job.json').symlink_to(outside)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'job_state_invalid'):
            self.run_job(lambda *a, **k: self.fail('invalid state must not send'))

    def test_bundle_is_deterministic_and_needs_no_local_runtime_or_credentials(self):
        task = Path(self.temp.name)/'task'
        kit = Path(self.temp.name)/'kit'
        task.mkdir()
        kit.mkdir()
        (task/'task.toml').write_text('version = "1.0"\n')
        (kit/'adapter.py').write_text('print("synthetic")\n')
        (kit/'private.txt').write_text('excluded kit data')
        opts = dict(cloud=options('verify'), services={'gitlab': '127.0.0.2'})
        with patch.object(client, 'access', side_effect=AssertionError('no credential access')), patch.object(client.subprocess, 'run', side_effect=AssertionError('no runtime execution')):
            first = client.bundle(task, kit, opts)
            os.utime(task/'task.toml', (2_000_000_000, 2_000_000_000))
            self.assertEqual(first, client.bundle(task, kit, opts))
        with client.tarfile.open(fileobj=io.BytesIO(first), mode='r:gz') as archive:
            self.assertEqual(archive.getnames(), ['task/task.toml', 'kit/adapter.py', 'options.json'])
            public = json.load(archive.extractfile('options.json'))['cloud']
            self.assertEqual(public, client.cloud_options(options('verify'), ['gitlab']))
            self.assertNotIn('upload_authorized', public)


if __name__ == '__main__':
    unittest.main()
