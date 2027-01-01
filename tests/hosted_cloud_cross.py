"""Client and Runner modules, local synthetic protocol/ledger regression; no cloud acceptance.

Pass the separate Cloud checkout as argv[1]. Its real validation, ledger and
artifact validators are loaded; no server listener, credential access, provider,
VM, Docker, uv or Harbor process is started.
"""
import base64
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
CLOUD = Path(sys.argv.pop(1)).resolve()


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


client = load('cross_hosted_client', ROOT/'src/hosted_client.py')
cloud = load('cross_cloud_jobs', CLOUD/'runner/jobs.py')
sys.path.insert(0, str(CLOUD/'runner'))
sys.modules['jobs'] = cloud
server = load('cross_cloud_server', CLOUD/'runner/server.py')
FIXTURE = json.loads((ROOT/'tests/fixtures/cloud-job-protocol-v1.json').read_text())
BINDINGS = json.loads(FIXTURE['request']['headers']['X-Genesis-Service-Bindings'])
RUNNER = ('https://synthetic.invalid', 'synthetic-local-ticket')


class CrossTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.ledger = cloud.JobLedger(self.root/'cloud.sqlite')
        self.addCleanup(lambda: self.ledger.db.close())
        self.count = 0
        self.posts = 0
        self.catalog = copy.deepcopy(FIXTURE['catalog'])
        self.task, self.kit = self.root/'task', self.root/'kit'
        self.task.mkdir()
        self.kit.mkdir()
        (self.task/'task.toml').write_text('version = "1.0"\n')
        (self.kit/'adapter.py').write_text('print("synthetic")\n')

    def package(self, mode):
        opts = dict(cloud=dict(mode=mode, source='cloud', runtime='instabox', service_bindings=BINDINGS, upload_authorized=True),
                    desktop=False, steps=1, agent='synthetic', services={'gitlab': '127.0.0.2'}, hosted_required=['gitlab'])
        return client.bundle(self.task, self.kit, opts), opts['cloud']

    def send(self, method, route, body=None, *, runner, metadata=None, timeout=None):
        self.assertEqual(runner, RUNNER)
        if route == client.RECOVERY:
            self.assertEqual(method, 'GET')
            return self.ledger.recovery(runner[1], metadata['X-Genesis-Fingerprint'], metadata.get('Idempotency-Key'))
        if method == 'POST':
            self.posts += 1
            submission = cloud.validate_submission(metadata, body, lambda: self.catalog)
            identity = dict(mode=submission.mode, source=submission.source, runtime=submission.runtime,
                            input_sha256=submission.input_sha256, service_bindings=submission.service_bindings)
            action, row = self.ledger.reserve(runner[1], submission.idempotency_key, submission.fingerprint, identity, 'a'*32)
            if action == 'new':
                self.count += 1
                self.ledger.update(row['id'], 'complete', audit={'synthetic_only': True})
            else:
                self.assertEqual(action, 'existing')
            return {'job': row['id']}
        self.assertEqual(method, 'GET')
        row = self.ledger.get(route.rsplit('/', 1)[1])
        return {**{k: row[k] for k in ('mode', 'source', 'runtime', 'input_sha256', 'service_bindings', 'stage', 'error', 'audit')}, 'job': row['id']}

    def test_client_and_runner_share_public_protocol_and_catalog_vectors(self):
        self.assertEqual(FIXTURE, json.loads((CLOUD/'runner/fixtures/cloud-job-protocol-v1.json').read_text()))
        local = json.loads((ROOT/'tests/fixtures/catalog-authority-v1.json').read_text())
        remote = json.loads((CLOUD/'tests/fixtures/catalog_v1.json').read_text())
        self.assertEqual(local['catalog'], remote['expected_catalog'])
        for key in ('legacy_catalog', 'normalized_capabilities', 'canonical_capabilities'):
            self.assertEqual(local[key], remote[key], key)

    def test_all_three_modes_cross_real_validator_and_client_without_runtime_execution(self):
        for mode in ('verify', 'check', 'eval'):
            with self.subTest(mode=mode):
                payload, options = self.package(mode)
                # Separate synthetic job IDs per mode; the ledger never runs a
                # real mode here. This only tests serialization and recovery.
                self.ledger.db.execute('DELETE FROM jobs')
                self.ledger.db.commit()
                target = self.root/mode
                first = client.cloud_job(payload, options, target, services=['gitlab'], runner=RUNNER, send=self.send)
                second = client.cloud_job(payload, options, target, services=['gitlab'], runner=RUNNER, send=self.send)
                self.assertEqual(first, second)
                self.assertEqual(first['mode'], mode)
                self.assertNotIn('runtime_ready', first)
        self.assertEqual(self.posts, 3)
        self.assertEqual(self.count, 3)

    def test_model_free_eval_proofs_round_trip_through_both_artifact_validators(self):
        synthetic = load('synthetic_artifacts', ROOT/'tests/hosted_job_synthetic.py')
        headers = FIXTURE['request']['headers']
        for kind, agent, fields in [
            ('runtime_probe', 'genesis_runtime:RuntimeAgent', {}), ('package_probe', 'nop', {}),
            ('package_patch', 'nop', dict(fixture='negative')),
            ('package_fixture', 'genesis_fixture:FixtureAgent', dict(fixture='good', steps=[])),
            ('package_fixture', 'genesis_fixture:FixtureAgent', dict(fixture='good', steps=['open', 'close'])),
        ]:
            with self.subTest(kind=kind, fields=fields):
                proof = dict(kind=kind, context_sha256='b'*64, **fields)
                cfg = dict(cloud=synthetic.options(), services={'gitlab': '127.0.0.2'}, hosted_required=['gitlab'],
                           desktop=False, agent=agent, steps=len(fields.get('steps', [])) or 1, proof=proof)
                self.assertEqual(client.proof_request(cfg), proof)
                payload = client.bundle(self.task, self.kit, cfg)
                submitted = cloud.validate_submission(headers, payload, lambda: self.catalog)
                self.assertEqual(submitted.options['proof'], proof)
                identity = dict(client.cloud_options(cfg['cloud']), input_sha256=hashlib.sha256(payload).hexdigest())
                job = SimpleNamespace(id=synthetic.JOB, options=submitted.options, services=submitted.services, **identity)
                identity['job'] = job.id
                files = {'harbor/trial/result.json': b'{"verifier_result":{"rewards":{"reward":0}}}'}
                vm = synthetic.seal(dict(identity, proof=proof, eval_count=1, runtime_ready=False, harbor_exit=0), files)
                data, outer = synthetic.artifact(vm, files)
                outer.update(identity)
                self.assertEqual(server.validate_vm_artifact(data, job), vm)
                self.assertEqual(client.cloud_result(data, outer, identity, proof), vm)

    def test_manual_reply_survives_verifier_vm_archive_and_client_receive(self):
        verifier = load('cross_reply_checks', ROOT/'skills/write-eval/assets/checks.py')
        vm = load('cross_vm_packer', CLOUD/'runner/vm/vm.py')
        evidence, logs = self.root/'evidence', self.root/'logs'
        folder = Path('harbor/trial/verifier')
        (evidence/'replies').mkdir(parents=True)
        (logs/folder).mkdir(parents=True)
        for index in (1, 2):
            reply = dict(stdin='private-input', stderr='private-diagnostic', exit_status=0,
                         stdout=json.dumps(dict(id=index, items=[dict(qty=3, note='private-note')])))
            (evidence/'replies'/f'{index:04d}.json').write_text(json.dumps(reply))
        manual = dict(check='m1', then='Show the confirmed order', reason='Inspect the item count',
                      reply=dict(record=2, fields=['id', 'items.qty']))
        checks_file = self.task/'checks.json'
        checks_file.write_text(json.dumps(dict(checks=[], journey=[dict(manual=[manual])])))
        self.assertEqual(verifier.main(['--checks', str(checks_file), '--evidence', str(evidence),
                                        '--rows', str(self.root/'rows'), '--out', str(logs/folder)]), 0)
        identity = dict(job='a'*32, mode='eval', source='cloud', runtime='instabox',
                        input_sha256=hashlib.sha256(checks_file.read_bytes()).hexdigest(), service_bindings={})
        receipt = dict(identity, eval_count=1, runtime_ready=False, harbor_exit=0)
        archive = self.root/'result.tgz'
        vm.package_result(logs, archive, receipt)
        data = archive.read_bytes()
        job = SimpleNamespace(id=identity['job'], **identity)
        self.assertEqual(server.validate_vm_artifact(data, job), receipt)
        audit = dict(result_sha256=hashlib.sha256(data).hexdigest(), receipt_path='instabox.json',
                     vm_receipt_sha256=hashlib.sha256((logs/'instabox.json').read_bytes()).hexdigest(),
                     cleanup_verified=True, machine_deleted=True, eval_count=1, runtime_ready=False)
        self.assertEqual(client.cloud_result(data, dict(identity, stage='complete', audit=audit), identity), receipt)
        download = self.root/'download'
        client.receive(data, download, 1, None)
        body = (download/folder/'behavior.json').read_bytes()
        self.assertEqual(body, (logs/folder/'behavior.json').read_bytes())
        self.assertNotIn(b'private-', body)
        selected, = json.loads(body)['manual_replies']
        self.assertEqual((selected['record'], selected['status']), (2, 'partial'))
        self.assertEqual(selected['observed'], {'id': 2, 'items': [{'qty': 3}]})

    def test_cloud_live_drift_blocks_every_mode_and_never_reserves_execution(self):
        self.catalog['services']['gitlab']['capability_sha256'] = 'f'*64
        for mode in ('verify', 'check', 'eval'):
            payload, opts = self.package(mode)
            headers = {'X-Genesis-Mode': mode, 'X-Genesis-Source': 'cloud', 'X-Genesis-Runtime': 'instabox',
                       'X-Genesis-Service-Bindings': json.dumps(opts['service_bindings']), 'Idempotency-Key': 'synthetic-key-001'}
            with self.assertRaises(cloud.Blocked) as caught:
                cloud.validate_submission(headers, payload, lambda: self.catalog)
            self.assertEqual(caught.exception.code, 'binding_mismatch')
        self.assertEqual(self.count, 0)

    def test_lost_reply_or_upload_reuses_one_guard_and_one_execution(self):
        for fault in ('lost_reply', 'lost_upload', 'racing_upload'):
            with self.subTest(fault=fault):
                payload, opts = self.package('eval')
                target = self.root/fault
                self.ledger.db.execute('DELETE FROM jobs')
                self.ledger.db.commit()
                before, writes, observed = self.count, [], []
                def flaky(method, route, body=None, **kw):
                    if method == 'POST':
                        self.assertEqual(route, client.GUARDED)
                        self.assertEqual(client.read_cloud_state(target/'job.json')['idempotency_key'], kw['metadata']['Idempotency-Key'])
                        writes.append((body, kw['metadata']))
                        if len(writes) == 1:
                            if fault == 'lost_reply':
                                self.send(method, route, body, **kw)
                            raise ConnectionResetError()
                        if fault == 'racing_upload':
                            self.send(method, route, body, **kw)  # original arrives late
                    return self.send(method, route, body, **kw)
                result = client.cloud_job(payload, opts, target, runner=RUNNER, send=flaky, on_status=observed.append)
                self.assertEqual(result['stage'], 'complete')
                self.assertEqual(observed, [result])
                self.assertEqual(self.count, before + 1)
                self.assertEqual(len(writes), 1 if fault == 'lost_reply' else 2)
                self.assertEqual(writes[0], writes[-1])

    def test_unknown_without_id_reconciles_read_only_and_does_not_disclose_key(self):
        payload, opts = self.package('eval')
        target = self.root/'without-id'
        def offline(method, route, body=None, **kw):
            if method == 'POST':
                self.send(method, route, body, **kw)
                raise TimeoutError()
            if 'Idempotency-Key' in kw['metadata']:
                raise ConnectionResetError()
            return self.send(method, route, body, **kw)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'outcome_unknown'):
            client.cloud_job(payload, opts, target, runner=RUNNER, send=offline)
        original = (target/'job.json').read_bytes()
        self.assertNotIn('job', json.loads(original))
        with patch.object(client, 'request', side_effect=self.send) as network:
            result = client.reconcile_attempt(target, runner=RUNNER)
            self.assertTrue(all(c.args[0] == 'GET' for c in network.call_args_list))
            self.assertTrue(result['accepted'] and result['recovered_by_request'])
            self.assertEqual(result['job'], 'a'*32)
            self.assertNotIn(json.loads(original)['idempotency_key'], str(result))
            self.assertEqual(original, (target/'job.json').read_bytes())
        self.assertEqual(client.cloud_job(None, dict(opts, input_sha256=json.loads(original)['identity']['input_sha256']),
                                          target, runner=RUNNER, send=self.send)['job'], 'a'*32)
        self.assertEqual(self.posts, 1)

    def test_no_id_before_admission_is_pending_until_deadline_then_not_accepted(self):
        payload, opts = self.package('eval')
        target = self.root/'pending'
        def offline(method, route, body=None, **kw):
            if method == 'POST':
                raise TimeoutError()
            return self.send(method, route, body, **kw)
        with self.assertRaisesRegex(client.CloudJobBlocked, 'outcome_unknown'):
            client.cloud_job(payload, opts, target, runner=RUNNER, send=offline)
        with patch.object(client, 'request', side_effect=self.send):
            self.assertEqual(client.reconcile_attempt(target, runner=RUNNER)['status'], 'admission_pending')
            self.ledger.now = lambda now=self.ledger.now(): now + cloud.ADMISSION_WINDOW + 1
            result = client.reconcile_attempt(target, runner=RUNNER)
            self.assertEqual(result['status'], 'not_accepted')
            self.assertFalse(result['accepted'])
        self.assertEqual(self.posts, 0)

    def test_server_restart_preserves_known_job_and_client_only_gets(self):
        payload, opts = self.package('eval')
        calls = []
        def interrupted(method, route, body=None, **kwargs):
            if route == client.RECOVERY:
                return self.send(method, route, body, **kwargs)
            calls.append(method)
            if method == 'GET':
                raise ConnectionResetError()
            accepted = self.send(method, route, body, **kwargs)
            self.ledger.update(accepted['job'], 'run')
            return accepted
        with self.assertRaisesRegex(client.CloudJobBlocked, 'status_unavailable'):
            client.cloud_job(payload, opts, self.root/'resume', runner=RUNNER, send=interrupted)
        self.ledger.recover()
        result = client.cloud_job(payload, opts, self.root/'resume', runner=RUNNER, send=self.send)
        self.assertEqual(result['stage'], 'blocked')
        self.assertEqual(result['error'], 'job_interrupted')
        self.assertEqual(self.posts, 1)
        self.assertEqual(self.count, 1)

    def test_shared_fixture_archive_is_accepted_and_check_proof_matches_both_ends(self):
        request = FIXTURE['request']
        submitted = cloud.validate_submission(request['headers'], base64.b64decode(request['body_base64']), lambda:FIXTURE['catalog'])
        self.assertEqual(submitted.mode, 'eval')
        self.assertEqual(submitted.input_sha256, request['input_sha256'])
        receipt = copy.deepcopy(FIXTURE['vm_receipt_example'])
        payload_files = {name: value.encode() for name, value in FIXTURE['vm_receipt_payload_example'].items()}
        manifest = [dict(path=name, bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
                    for name, raw in sorted(payload_files.items())]
        self.assertEqual(hashlib.sha256(cloud.canonical(manifest)).hexdigest(), receipt['result_sha256'])
        data = io.BytesIO()
        raw = cloud.canonical(receipt)
        with tarfile.open(fileobj=data, mode='w:gz') as archive:
            for name, body in [('instabox.json', raw), *payload_files.items()]:
                member = tarfile.TarInfo(name)
                member.size = len(body)
                archive.addfile(member, io.BytesIO(body))
        data = data.getvalue()
        identity = {key:receipt[key] for key in ('job','mode','source','runtime','input_sha256','service_bindings')}
        job = SimpleNamespace(id=receipt['job'], services=tuple(sorted(receipt['service_bindings'])),
                              **{key:value for key,value in identity.items() if key != 'job'})
        self.assertEqual(server.validate_vm_artifact(data, job), receipt)
        audit = dict(FIXTURE['outer_audit_example'], result_sha256=hashlib.sha256(data).hexdigest(),
                     vm_receipt_sha256=hashlib.sha256(raw).hexdigest(), cleanup_verified=True, machine_deleted=True)
        self.assertEqual(client.cloud_result(data, dict(identity, stage='complete', audit=audit), identity), receipt)

        damaged = copy.deepcopy(receipt)
        damaged['check_steps'].pop()
        damaged_raw = cloud.canonical(damaged)
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode='w:gz') as archive:
            for name, body in [('instabox.json', damaged_raw), *payload_files.items()]:
                member = tarfile.TarInfo(name)
                member.size = len(body)
                archive.addfile(member, io.BytesIO(body))
        broken = output.getvalue()
        with self.assertRaises(cloud.Blocked):
            server.validate_vm_artifact(broken, job)
        audit.update(result_sha256=hashlib.sha256(broken).hexdigest(),
                     vm_receipt_sha256=hashlib.sha256(damaged_raw).hexdigest(), check_steps=damaged['check_steps'])
        with self.assertRaises(client.CloudJobBlocked):
            client.cloud_result(broken, dict(identity, stage='complete', audit=audit), identity)

        tampered_files = dict(payload_files, **{'vm.log': b'tampered synthetic payload\n'})
        tampered = io.BytesIO()
        with tarfile.open(fileobj=tampered, mode='w:gz') as archive:
            for name, body in [('instabox.json', raw), *tampered_files.items()]:
                member = tarfile.TarInfo(name)
                member.size = len(body)
                archive.addfile(member, io.BytesIO(body))
        tampered = tampered.getvalue()
        with self.assertRaises(cloud.Blocked):
            server.validate_vm_artifact(tampered, job)
        tampered_audit = dict(audit, result_sha256=hashlib.sha256(tampered).hexdigest(),
                              vm_receipt_sha256=hashlib.sha256(raw).hexdigest(), check_steps=receipt['check_steps'])
        with self.assertRaisesRegex(client.CloudJobBlocked, 'vm_receipt_digest_mismatch'):
            client.cloud_result(tampered, dict(identity, stage='complete', audit=tampered_audit), identity)

    def test_deleted_and_expired_jobs_never_make_the_client_resubmit_even_after_tombstone_expiry(self):
        for cleanup in ('delete', 'expire'):
            with self.subTest(cleanup=cleanup):
                now = [1_000_000.0]
                store = cloud.JobLedger(self.root/(cleanup+'.sqlite'), now=lambda:now[0])
                self.addCleanup(store.db.close)
                payload, options = self.package('eval')
                posts, frozen = [], {}
                job = 'c'*32
                def send(method, route, body=None, *, runner, metadata=None, timeout=None):
                    if route == client.RECOVERY:
                        return None  # old, unguarded keys can be reused after retention
                    if method == 'POST':
                        posts.append(method)
                        submission = cloud.validate_submission(metadata, body, lambda:self.catalog)
                        identity = {key:getattr(submission, key) for key in ('mode','source','runtime','input_sha256','service_bindings')}
                        frozen.update(identity=identity, fingerprint=submission.fingerprint, key=submission.idempotency_key)
                        action, _ = store.reserve(runner[1], submission.idempotency_key, submission.fingerprint, identity, job)
                        self.assertEqual(action, 'new')
                        store.update(job, 'complete')
                        return {'job':job}
                    self.assertEqual(method, 'GET')
                    row = store.get(job)
                    if row is None:
                        raise client.RunnerTransportError('synthetic HTTP 404')
                    return dict(frozen['identity'], job=job, stage=row['stage'], error=row['error'], audit=row['audit'])
                target = self.root/cleanup
                client.cloud_job(payload, options, target, runner=RUNNER, send=send)
                if cleanup == 'delete':
                    self.assertTrue(store.delete(job, RUNNER[1]))
                else:
                    now[0] += cloud.JOB_TTL + 1
                    store.expire()
                self.assertEqual(store.reserve(RUNNER[1], frozen['key'], frozen['fingerprint'], frozen['identity'], 'd'*32)[0], 'expired')
                expires = store.db.execute('SELECT expires FROM tombstones').fetchone()[0]
                self.assertEqual(expires, 1_000_000.0 + 30*24*60*60)
                with self.assertRaisesRegex(client.CloudJobBlocked, 'status_unavailable'):
                    client.cloud_job(payload, options, target, runner=RUNNER, send=send)
                now[0] = expires + 1
                # The server permits a new explicit reservation after retention.
                # An existing client ledger still only queries its old job ID.
                self.assertEqual(store.reserve(RUNNER[1], frozen['key'], frozen['fingerprint'], frozen['identity'], 'd'*32)[0], 'new')
                with self.assertRaisesRegex(client.CloudJobBlocked, 'status_unavailable'):
                    client.cloud_job(payload, options, target, runner=RUNNER, send=send)
                self.assertEqual(posts, ['POST'])


if __name__ == '__main__':
    unittest.main()
