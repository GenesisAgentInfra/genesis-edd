import base64
import hashlib
import hmac
import io
import json
import os
import sys
import tarfile
import tempfile
import time
import traceback
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import server
from twins import Twins
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'src'))
import hosted_client


class ScopedModelClient(unittest.TestCase):
    provider = 'openai'
    local = dict(repo='/synthetic/project',node='/node',source='environment')
    job = 'a'*32
    digest = 'b'*64
    runner = ('https://runner.invalid','ticket')

    def test_no_key_read_when_waiting_or_payload_mismatches(self):
        with patch.object(hosted_client, 'request', return_value={}) as request, \
                patch.object(hosted_client.subprocess, 'run') as wrap:
            self.assertFalse(hosted_client.submit_model_key(self.job, self.digest, self.provider, self.local, self.runner))
            request.return_value = dict(public_key='fixture', payload_sha256='c'*64)
            with self.assertRaises(ValueError):
                hosted_client.submit_model_key(self.job, self.digest, self.provider, self.local, self.runner)
            wrap.assert_not_called()

    def test_only_selected_secret_reaches_wrapper_and_only_ciphertext_is_sent(self):
        with patch.dict(os.environ, dict(OPENAI_API_KEY='example-one',ANTHROPIC_API_KEY='example-two',
                                        GENESIS_EDD_RUNNER_TOKEN='ticket',NODE_OPTIONS='unrelated'),clear=True), \
                patch.object(hosted_client, 'request', side_effect=[
                    dict(public_key='fixture',payload_sha256=self.digest), {'accepted': True}]) as request, \
                patch.object(hosted_client.subprocess,'run') as wrap:
            wrap.return_value.returncode=0
            wrap.return_value.stdout=b'a'*512
            self.assertTrue(hosted_client.submit_model_key(self.job,self.digest,self.provider,self.local,self.runner))
            self.assertEqual(wrap.call_args.kwargs['env'],{'OPENAI_API_KEY':'example-one'})
            self.assertNotIn('example-one',str(wrap.call_args.args))
            self.assertNotIn(b'example-one',wrap.call_args.kwargs['input'])
            self.assertEqual(json.loads(request.call_args.args[2]),{'ciphertext':'a'*512})
            self.assertEqual(request.call_args.args[:2], ('POST','/v1/jobs/'+self.job+'/model-key'))

    def test_unsupported_runner_refused_before_upload(self):
        with patch.object(hosted_client,'request',return_value={'protocol':1}) as request, \
                patch.object(hosted_client,'access',return_value=self.runner), \
                patch.object(hosted_client,'bundle') as bundle, \
                patch.object(sys,'argv',['client','task','kit','logs','1',json.dumps({'model_provider':'openai'}),json.dumps(self.local)]):
            with self.assertRaisesRegex(RuntimeError,'does not support'):
                hosted_client.main()
            bundle.assert_not_called()
            self.assertEqual(request.call_count,1)

    def test_each_attempt_uses_the_upload_digest_for_model_access(self):
        from vm import vm
        jobs = [self.job, 'b'*32]
        payload = b'synthetic task'
        payload_digest = hashlib.sha256(payload).hexdigest()
        replies = [{'model_key':'rsa-oaep-sha256-v1'}]
        options = json.dumps(dict(model_provider=self.provider, desktop=False))
        with tempfile.TemporaryDirectory() as folder, patch.object(hosted_client,'access',return_value=self.runner), \
                patch.object(hosted_client,'bundle',return_value=payload), patch.object(time,'sleep'), \
                patch.object(hosted_client,'submit_model_key',return_value=True) as handoff, \
                patch.object(sys,'argv',['client','task','kit',folder,'2',options,json.dumps(self.local)]):
            root = Path(folder)
            for job in jobs:
                logs = root/job
                trial = logs/'harbor'/job
                trial.mkdir(parents=True)
                (trial/'result.json').write_text('{}')
                archive = root/'result.tgz'
                vm.package_result(logs, archive, dict(harbor_exit=0, model_access=dict(provider=self.provider, scope='attempt')))
                data = archive.read_bytes()
                audit = dict(machine_deleted=True, result_sha256=hashlib.sha256(data).hexdigest())
                replies.extend([dict(job=job), dict(stage='run'), dict(stage='complete', error=None, audit=audit), data, {}])
            with patch.object(hosted_client,'request',side_effect=replies):
                hosted_client.main()
            self.assertEqual([call.args[:2] for call in handoff.call_args_list], [(job, payload_digest) for job in jobs])
            for number, job in enumerate(jobs, 1):
                submission = json.loads((root/f'attempt-{number}'/'submission.json').read_bytes())
                self.assertEqual(submission, dict(job=job, payload_sha256=payload_digest))
                self.assertTrue((root/'harbor'/job/'result.json').is_file())

    def test_single_handoff_failure_does_not_stop_cleanup_or_resubmit(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(hosted_client,'access',return_value=self.runner), \
                patch.object(hosted_client,'bundle',return_value=b'payload'), patch.object(time,'sleep'), \
                patch.object(hosted_client,'request',side_effect=[
                    {'model_key':'rsa-oaep-sha256-v1'}, {'job':self.job}, {'stage':'run'}, {'stage':'run'},
                    {'stage':'failed','audit':{'machine_deleted': True},'error':'stopped'}, RuntimeError(), {}]) as req, \
                patch.object(hosted_client,'submit_model_key',side_effect=TimeoutError('opaque')) as wrap, \
                patch.object(sys,'argv',['client','task','kit',folder,'1',json.dumps({'model_provider':'openai'}),json.dumps(self.local)]):
            with self.assertRaisesRegex(RuntimeError,'not confirmed'):
                hosted_client.main()
            self.assertEqual(wrap.call_count,1)
            self.assertEqual(req.call_args.args,('DELETE','/v1/jobs/'+self.job))
            self.assertTrue(json.loads((Path(folder)/'attempt-1/receipt.json').read_bytes())['audit']['machine_deleted'])


class HostedDownloadTests(unittest.TestCase):
    submit = 'POST /v1/jobs'
    poll = 'GET /v1/jobs/one'
    result = poll+'/result'
    delete = 'DELETE /v1/jobs/one'
    done = dict(stage='complete',error=None,audit={'machine_deleted':True})

    def http_error(self, code):
        return hosted_client.HTTPError('https://runner.invalid',code,'private-ticket',{},None)

    def trial(self, responses, expected, failure=None):
        calls = []
        replies = iter(responses)
        output = io.StringIO()
        def send(req, timeout):
            calls.append(req.get_method()+' '+req.selector)
            reply = next(replies)
            if isinstance(reply,Exception):
                raise reply
            if isinstance(reply,io.BytesIO):
                return reply
            stream = io.BytesIO(reply if isinstance(reply,bytes) else json.dumps(reply).encode())
            stream.headers = {}
            return stream

        with tempfile.TemporaryDirectory() as folder, patch.object(hosted_client,'build_opener') as opener, \
                patch.object(hosted_client,'access',return_value=('https://runner.invalid','private-ticket')), \
                patch.object(hosted_client,'bundle',return_value=b'payload'), patch.object(time,'sleep'), \
                patch.object(sys,'argv',['client','task','kit',folder,'1','{"desktop":true}']), \
                patch.object(sys,'stdout',output), patch.object(sys,'stderr',output):
            opener.return_value.open.side_effect = send
            if failure:
                with self.assertRaisesRegex(Exception,failure) as caught:
                    hosted_client.main()
                traceback.print_exception(type(caught.exception),caught.exception,None,file=output)
            else:
                hosted_client.main()
                self.assertEqual((Path(folder)/'harbor/trial/agent/desktop.mp4').read_bytes(),b'movie')
            self.assertEqual(calls,expected)
            self.assertNotIn('private-ticket',output.getvalue())
            return output.getvalue()

    def test_retry_reads_of_the_same_job_only(self):
        from vm import vm
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            movie = root/'logs/harbor/trial/agent/desktop.mp4'
            movie.parent.mkdir(parents=True)
            movie.write_bytes(b'movie')
            archive = root/'result.tgz'
            vm.package_result(root/'logs',archive,dict(desktop=True,harbor_exit=0))
            data = archive.read_bytes()
        short = io.BytesIO(data[:10])
        short.headers = {'Content-Length':str(len(data))}
        self.trial([{'job':'one'},hosted_client.URLError(TimeoutError('private-ticket')),self.done,
                    self.http_error(503),short,data,{'removed':True}],
                   [self.submit,self.poll,self.poll,self.result,self.result,self.result,self.delete])
        self.trial([{'job':'one'},self.done,data,self.http_error(502)],
                   [self.submit,self.poll,self.result,self.delete],'result cleanup unverified.*502')

    def test_uncertain_live_job_is_neither_recreated_nor_deleted(self):
        self.trial([TimeoutError('private-ticket')],[self.submit],'TimeoutError')
        self.trial([{'job':'one'},{'stage':'run'}]+[ConnectionResetError('private-ticket')]*3,
                   [self.submit]+[self.poll]*4,'ConnectionResetError')
        self.trial([{'job':'one'},self.http_error(401)],[self.submit,self.poll],'HTTP 401')
        self.trial([{'job':'one'},b'invalid'],[self.submit,self.poll],'Expecting value')

    def test_terminal_errors_acknowledge_once_and_preserve_diagnostics(self):
        once = [self.submit,self.poll,self.result,self.delete]
        bad = dict(self.done,audit={'machine_deleted':True,'result_sha256':'0'*64})
        self.trial([{'job':'one'},bad,b'bad',{}],once,'does not match')
        self.trial([{'job':'one'},self.done,self.http_error(403),{}],once,'HTTP 403')
        self.trial([{'job':'one'},self.done]+[TimeoutError('private-ticket')]*3+[{}],
                   [self.submit,self.poll]+[self.result]*3+[self.delete],'TimeoutError')
        failed = dict(stage='failed',error=None,audit={})
        output = self.trial([{'job':'one'},failed,self.http_error(404),self.http_error(503)],
                            once,'Machine cleanup unverified')
        self.assertIn('HTTP 404',output)
        self.assertIn('result cleanup unverified: Genesis runner HTTP 503',output)


class CloudLoginTests(unittest.TestCase):
    @patch.dict(os.environ, {}, clear=True)
    def test_default_cloud_and_trusted_overrides(self):
        self.assertEqual(hosted_client.cloud_origin(), 'https://genesis-runner-production.up.railway.app')
        os.environ['GENESIS_EDD_CLOUD_URL'] = 'https://team.example/'
        self.assertEqual(hosted_client.cloud_origin(), 'https://team.example')
        self.assertEqual(hosted_client.cloud_origin('https://custom.example'), 'https://custom.example')

    @patch.dict(os.environ, dict(RUNNER_SIGNING_KEY='k'*32, GITHUB_OAUTH_CLIENT_ID='testclient',
                                 GITHUB_OAUTH_CLIENT_SECRET='s'*32), clear=True)
    def test_session_headers_and_self_hosted_runner_agree(self):
        now = 1800000000
        def respond(req, **kwargs):
            handler = server.Handler.__new__(server.Handler)
            handler.path, handler.command = req.selector, req.get_method()
            handler.headers = Message()
            for name, value in req.header_items():
                handler.headers[name] = value
            self.assertEqual(handler.headers.get('X-Genesis-Session-TTL'), '604800')
            handler.rfile = io.BytesIO(req.data or b'')
            handler.headers['Content-Length'] = str(len(req.data or b''))
            def reply(status, data):
                self.assertEqual(status, 200)
                response = io.BytesIO(json.dumps(data).encode())
                response.headers = {}
                return response
            handler.reply = reply
            return handler.route()

        self.assertEqual(server.session_ttl({}), 3600)
        self.assertEqual(server.session_ttl({'X-Genesis-Session-TTL': '700000'}), 3600)
        device = dict(device_code='synthetic', user_code='TEST-CODE', expires_in=60,
                      verification_uri='https://github.com/login/device')
        with patch.object(time, 'time', return_value=now) as clock, patch.object(time, 'sleep'), \
                patch.object(server, 'github_user', return_value=(12, 'demo')), \
                patch.object(hosted_client, 'build_opener') as opener, patch.object(sys, 'stderr', io.StringIO()), \
                patch.object(hosted_client, 'http_json', side_effect=[device,
                    {'access_token':'synthetic-github', 'scope':'read:user'}]), \
                patch.object(hosted_client, 'save_runner_profile') as save:
            opener.return_value.open.side_effect = respond
            result = hosted_client.cloud_login(None)
            self.assertEqual(result, dict(status='authenticated', login='demo', expires_at=now+604800))
            ticket = save.call_args.args[1]
            clock.return_value = now + 604799
            self.assertTrue(server.authorized(ticket))
            clock.return_value += 1
            self.assertFalse(server.authorized(ticket))

    @patch.dict(os.environ, {}, clear=True)
    def test_expired_or_excessive_sessions_are_not_saved(self):
        now = 1800000000
        device = dict(device_code='synthetic', user_code='TEST-CODE', expires_in=60,
                      verification_uri='https://github.com/login/device')
        for expiry in (now, now + 604800 + 101):
            ticket = f'{expiry}.12.' + 'a'*32 + '.' + 'b'*64
            with self.subTest(expiry=expiry), patch.object(time, 'time', return_value=now), \
                    patch.object(time, 'sleep'), patch.object(sys, 'stderr', io.StringIO()), \
                    patch.object(hosted_client, 'http_json', side_effect=[device,
                        {'access_token':'synthetic-github', 'scope':'read:user'}]), \
                    patch.object(hosted_client, 'request', side_effect=[
                        dict(status='available', github_client_id='testclient'),
                        dict(ticket=ticket, login='demo', expires_at=expiry)]), \
                    patch.object(hosted_client, 'save_runner_profile') as save:
                with self.assertRaisesRegex(ValueError, 'invalid session'):
                    hosted_client.cloud_login(None)
                save.assert_not_called()

    @patch.dict(os.environ, {}, clear=True)
    def test_device_exchange_stores_only_private_runner_profile(self):
        expiry = int(time.time()) + 3600
        ticket = f'{expiry}.12.' + 'a'*32 + '.' + 'b'*64
        device = dict(device_code='synthetic', user_code='TEST-CODE', expires_in=60,
                      verification_uri='https://github.com/login/device', interval=5)
        with tempfile.TemporaryDirectory() as home, patch.object(Path, 'home', return_value=Path(home)), \
                patch.object(sys, 'stderr', io.StringIO()), patch.object(time, 'sleep'), \
                patch.object(hosted_client, 'http_json', side_effect=[device, {'error':'authorization_pending'},
                    {'access_token':'synthetic-github', 'scope':'read:user'}]), \
                patch.object(hosted_client, 'request', side_effect=[
                    dict(status='available', github_client_id='testclient'),
                    dict(ticket=ticket, login='demo', expires_at=expiry)]) as request:
            self.assertEqual(hosted_client.cloud_status()['status'], 'not_authenticated')
            result = hosted_client.cloud_login(None)
            self.assertEqual(result, dict(status='authenticated', login='demo', expires_at=expiry))
            self.assertEqual(request.call_args.args[:2], ('POST', '/v1/auth/exchange'))
            profile = Path(home)/'.config/genesis-edd/runner.json'
            self.assertEqual(profile.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(profile.read_text()), dict(url=hosted_client.DEFAULT_CLOUD_ORIGIN,
                                                                  login='demo', ticket=ticket))
            self.assertEqual(hosted_client.cloud_status()['login'], 'demo')
            with patch.object(time, 'time', return_value=expiry):
                self.assertEqual(hosted_client.cloud_status()['status'], 'expired')
            hosted_client.cloud_logout()
            self.assertFalse(profile.exists())


class RunnerTests(unittest.TestCase):
    @patch.dict(os.environ,{'RUNNER_SIGNING_KEY':'k'*64})
    def test_access(self):
        for delta,ok in [(60,True),(-1,False)]:
            stamp = str(int(time.time()+delta))+'.'+'a'*32
            sig = hmac.new(b'k'*64,stamp.encode(),hashlib.sha256).hexdigest()
            self.assertEqual(server.authorized(stamp+'.'+sig),ok)
            self.assertFalse(server.authorized(stamp+'.'+'a'*64))
        self.assertFalse(server.authorized(''))

    @patch.dict(os.environ,{'RUNNER_SIGNING_KEY':'k'*64})
    def test_self_service_ticket_is_expiring_and_bound_to_github_user(self):
        token, expiry = server.issue_user_ticket(123456)
        self.assertEqual(expiry, int(token.split('.', 1)[0]))
        self.assertTrue(server.authorized(token))
        self.assertEqual(server.principal(token), 'github:123456')
        self.assertEqual(server.ticket_parts(token)[1], '123456')
        parts = token.split('.')
        parts[1] = '654321'
        self.assertFalse(server.authorized('.'.join(parts)))

    @patch.dict(os.environ,{'GITHUB_OAUTH_CLIENT_ID':'Iv1.example123','GITHUB_OAUTH_CLIENT_SECRET':'client-secret-for-test'})
    def test_github_token_exchange_uses_app_credentials_and_returns_only_identity(self):
        payload = json.dumps({
            'app': {'client_id':'Iv1.example123'},
            'scopes':['read:user'],
            'user': {'id':123456,'login':'sample-user'},
        }).encode()
        captured = {}

        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): return None
            def read(self, maximum): return payload

        class Opener:
            def open(self, request, timeout):
                captured['request'] = request
                captured['timeout'] = timeout
                return Response()

        with patch.object(server,'build_opener',return_value=Opener()):
            self.assertEqual(server.github_user('gho_synthetic_test_token_1234567890'), (123456,'sample-user'))
        request = captured['request']
        self.assertEqual(request.full_url, 'https://api.github.com/applications/Iv1.example123/token')
        self.assertEqual(json.loads(request.data), {'access_token':'gho_synthetic_test_token_1234567890'})
        self.assertEqual(captured['timeout'], 8)
        self.assertNotIn('gho_synthetic_test_token_1234567890', request.full_url)

    def test_github_token_exchange_rejects_missing_configuration_and_excess_scopes(self):
        with patch.dict(os.environ,{},clear=True), patch.object(server,'build_opener') as opener:
            self.assertIsNone(server.github_user('gho_synthetic_test_token_1234567890'))
            opener.assert_not_called()
        with patch.dict(os.environ,{'GITHUB_OAUTH_CLIENT_ID':'Iv1.example123','GITHUB_OAUTH_CLIENT_SECRET':'client-secret-for-test'}):
            class Response:
                status = 200
                def __enter__(self): return self
                def __exit__(self, *args): return None
                def read(self, maximum):
                    return json.dumps({'app':{'client_id':'Iv1.example123'},'scopes':['repo'],
                                       'user':{'id':123456,'login':'sample-user'}}).encode()
            class Opener:
                def open(self, request, timeout): return Response()
            with patch.object(server,'build_opener',return_value=Opener()):
                self.assertIsNone(server.github_user('gho_synthetic_test_token_1234567890'))

    def test_reserved_sandbox_is_private_single_use_and_time_limited(self):
        import reserve
        from datetime import datetime, timezone, timedelta
        tomorrow = (datetime.now(timezone.utc)+timedelta(days=1)).date().isoformat()
        owner = 'a'*64
        data = dict(key='rkcs_test_'+'x'*20,expires=tomorrow)
        with tempfile.TemporaryDirectory() as d, patch.object(reserve,'BASE',Path(d)/'private'):
            with self.assertRaises(ValueError):
                reserve.reserve(owner,dict(data,key='sk_test_'+'x'*20))
            reserve.reserve(owner,data)
            with self.assertRaises(FileExistsError):
                reserve.reserve(owner,data)
            self.assertIsNone(reserve.consume('b'*64))
            self.assertEqual(reserve.consume(owner),(data['key'],tomorrow))
            self.assertIsNone(reserve.consume(owner))
            reserve.reserve(owner,data)
            os.utime(reserve.location(owner),(0,0))
            with self.assertRaises(ValueError):
                reserve.consume(owner)
            self.assertFalse(reserve.location(owner).exists())
            reserve.reserve(owner,data)
            os.utime(reserve.location(owner),(0,0))
            reserve.purge_expired()
            self.assertFalse(reserve.location(owner).exists())

    def test_native_sandbox_limits_and_secret_isolation(self):
        from native_stripe import Stripe
        stripe = Stripe()
        stripe.key = 'sk_live_invalid'
        with self.assertRaises(RuntimeError):
            stripe.send('GET','/v1/customers')
        def post(path,text):
            return stripe.call(dict(method='POST',path=path,mime='application/x-www-form-urlencoded',
                                    body=base64.b64encode(text.encode()).decode()))
        with patch.object(stripe,'send') as send:
            for target,data in [('/v1/payment_intents','amount=42'),('//host/',''),('/v1/customers/../payouts',''),
                                ('/v1/customers?expand=1',''),('/v1/customers','email=x@real.dev'),
                                ('/v1/customers','description=a&description=b'),('/v1/customers','source=x')]:
                self.assertEqual(post(target,data)[0],400)
            send.assert_not_called()
        with patch('native_stripe.provision') as provision:
            with self.assertRaises(ValueError):
                stripe.begin({'customers':[{'id':'injected'}]})
            provision.assert_not_called()

    def test_native_replay_order_and_cleanup_on_failure(self):
        import session
        job = session.Session()
        job.twins.providers = {'slack':{}}
        calls = []
        key = 'rkcs_test_'+'x'*20
        def send(self,method,path,fields=None,idem=None):
            calls.append((method,path,idem))
            if method=='GET':
                return 200,dict(data=[])
            return 200,dict(id='cus_1',livemode=False)
        with patch('native_stripe.provision',return_value=(key,'2030-01-01')),patch('native_stripe.Stripe.send',send), \
                patch.object(job.twins,'begin',return_value={'id':'run'}),patch.object(job.twins,'call',return_value=[200,{},{}]), \
                patch.object(job.twins,'finish',return_value=dict(initial={},final={},events=[
                    dict(service='slack',entry=dict(method='GET',status=200))])),patch.object(job.twins,'destroy',return_value={'deleted':True}):
            job.twins.record = {'id':'run'}
            job.begin({'stripe':{},'slack':{}})
            req = dict(service='stripe',method='POST',path='/v1/customers',mime='application/x-www-form-urlencoded',
                       body=base64.b64encode(b'name=Synthetic').decode(), idempotency='retry-A')
            job.call(req)
            job.call(dict(service='slack',method='GET',path='/auth.test'))
            job.call(req)
            evidence = job.finish()
            self.assertEqual([(e['seq'],e['service']) for e in evidence['events']],[(1,'stripe'),(2,'slack'),(3,'stripe')])
            self.assertEqual(len([c for c in calls if c[2]=='retry-A']),2)
            self.assertNotIn(key,json.dumps(evidence))
            with self.assertRaises(ValueError):
                job.call(req)
            with patch.object(job.adapters['stripe'],'snapshot',side_effect=RuntimeError('offline')):
                with self.assertRaises(RuntimeError):
                    job.destroy()
            self.assertIsNone(job.adapters['stripe'].key)
            job.twins.destroy.assert_called_once()

    def test_native_catalog_has_a_local_definition(self):
        import session
        base = Path(__file__).resolve().parents[2]/'skills/write-eval/assets'
        self.assertEqual(set(session.NATIVE),set(json.loads((base/'native.json').read_bytes())))
        for key,(describe,_) in session.NATIVE.items():
            spec = json.loads((base/'standins'/(key+'.json')).read_bytes())
            self.assertEqual(describe()['routes'],len(spec['routes']))
            self.assertNotIn(key,json.loads((base/'hosted.json').read_bytes()))

    def test_disconnected_response_replays_result_without_repeating_write(self):
        from vm import vm
        from http.client import RemoteDisconnected
        job=server.Job('owner')
        seen=[]
        def respond(request,timeout):
            seen.append(request.data)
            answer=job.exchange(request.data)
            if len(seen)==1:
                raise RemoteDisconnected()
            return io.BytesIO(json.dumps(answer).encode())
        with patch.object(job.twins,'call',return_value=[201,{'id':'created'},{}]) as write, \
                patch.object(vm,'CONTROL',dict(url='https://test.invalid/',token='synthetic')), \
                patch.object(vm,'urlopen',side_effect=respond):
            self.assertEqual(vm.cloud('call',service='store',method='POST')[0],201)
            self.assertEqual(seen[0],seen[1])
            write.assert_called_once()
            self.assertEqual(job.audit['replayed_responses'],1)
            with self.assertRaises(ValueError):
                job.exchange(seen[0].replace(b'POST',b'GET'))
            vm.cloud('call',service='store',method='POST')
            self.assertEqual(write.call_count,2)
            with self.assertRaises(ValueError):
                job.exchange(seen[0])

    def test_uncertain_provider_operation_cannot_be_reexecuted(self):
        job=server.Job('owner')
        with patch.object(job,'dispatch',side_effect=RuntimeError('lost outcome')) as provider:
            with self.assertRaises(RuntimeError):
                job.exchange(b'{"sequence":1}')
            for raw in [b'{"sequence":1}',b'{"sequence":2}',b'{}',b'{"sequence":true}']:
                with self.assertRaises(ValueError): job.exchange(raw)
            provider.assert_called_once()

    def test_documenso_draft_boundaries_and_evidence(self):
        from native_documenso import Documenso, draft, pdf
        from unittest.mock import Mock
        doc=Documenso()
        doc.rpc=Mock(return_value={'status':200,'data':{'id':'envelope_1'}})
        def send(path,data=None,mime='application/json',method='POST'):
            raw=data if isinstance(data,bytes) else json.dumps(data).encode() if data is not None else b''
            return doc.call(dict(method=method,path='/api/v2/'+path,mime=mime,
                                 body=base64.b64encode(raw).decode()))[0]
        for path in ('envelope/distribute','envelope/duplicate','envelope/../webhook','//external','folder/delete?x=2'):
            self.assertEqual(send(path,{}),422)
        self.assertEqual(send('folder?type=A&type=B',method='GET'),422)
        self.assertEqual(send('folder/create',b'{"name":"a","name":"b"}'),422)
        self.assertEqual(send('envelope/recipient/update-many',dict(envelopeId='e',data=[dict(id=1,email='user@example.com')])),422)
        payload=dict(title='Contract',type='DOCUMENT')
        for raw,mime in (draft(dict(payload,recipients=[dict(role='SIGNER',email='user@example.com')])),
                         draft(payload,b'%PDF-1.7'+b'a'*32768),draft(payload,b'bad'),draft(payload,filename='../x.pdf')):
            self.assertEqual(send('envelope/create',raw,mime),422)
        doc.rpc.assert_not_called()
        self.assertEqual(send('envelope/create',*draft(payload)),200)
        entry=doc.events[-1]['entry']
        self.assertEqual(entry['body']['files'][0]['sha256'],hashlib.sha256(pdf()).hexdigest())
        self.assertNotIn('JVBER',json.dumps(entry))
        self.assertNotIn('%PDF-',json.dumps(entry))
        doc.rpc.return_value={'removed':False}
        with self.assertRaises(RuntimeError): doc.destroy()
        doc.rpc.return_value={'removed':True}
        self.assertTrue(doc.destroy()['removed'])

    def test_documenso_data_only_seeds_use_assigned_folder_ids(self):
        from native_documenso import Documenso, upload
        from unittest.mock import Mock
        doc=Documenso()
        rows={'folders':[{'name':'Test','id':'folder_ref'}],
              'templates':[{'title':'T','folderId':'folder_ref','recipients':[{'name':'Client','role':'SIGNER','email':''}]}]}
        doc.rpc=Mock(side_effect=[dict(status=200,data=dict(id='official_id')),dict(status=200,data=dict(id='env')),
                                  dict(folders=[],envelopes=[])])
        doc.begin(rows)
        data=doc.rpc.call_args_list[1].args[0]
        parsed,_=upload(data['mime'],base64.b64decode(data['body']))
        self.assertEqual(parsed['payload']['folderId'],'official_id')
        self.assertEqual(parsed['payload']['type'],'TEMPLATE')
        self.assertEqual(rows['templates'][0]['folderId'],'folder_ref')
        for bad in ({'webhooks':[]},{'folders':[{}]*6},{'documents':[{'status':'COMPLETED'}]}):
            with self.assertRaises(ValueError): doc.begin(bad)

    def test_native_document_lifecycle_and_default_sdk_fields(self):
        from native_unstructured import Unstructured, VERSION
        from unittest.mock import Mock
        adapter=Unstructured()
        adapter.rpc=Mock(return_value={'removed':True,'version':VERSION,'elements':[{'type':'Table','text':'Example'}]})
        adapter.begin({'sources':[{'name':'Demo','type':'s3','config':{'bucket':'synthetic'}}],
                       'workflows':[{'name':'Process','id':'w','source_name':'Demo'}]})
        def form(name,filename='test.csv'):
            fields=(b'--x\r\nContent-Disposition: form-data; name="split_pdf_page"\r\n\r\ntrue\r\n'
                    b'--x\r\nContent-Disposition: form-data; name="strategy"\r\n\r\nhi_res\r\n') if name=='files' else b''
            return fields+('--x\r\nContent-Disposition: form-data; name="'+name+'"; filename="'+filename+
                           '"\r\nContent-Type: text/csv\r\n\r\nName,Qty\nExample,1\r\n--x--\r\n').encode()
        def request(verb,path,body=b'',code=200):
            status,data,_=adapter.call(dict(method=verb,path=path,mime='multipart/form-data; boundary=x',
                                            body=base64.b64encode(body).decode()))
            self.assertEqual(status,code,data)
            return data
        partition='/general/v0/general'
        for name in ('../test.txt','secret.pdf','data.exe'):
            request('POST',partition,form('files',name),422)
        adapter.rpc.assert_not_called()
        self.assertEqual(request('POST',partition,form('files'))[0]['type'],'Table')
        run='/api/v1/workflows/w/run'
        first=request('POST',run,form('input_files[]'),202)
        request('POST',run,form('input_files[]'),409)
        job='/api/v1/jobs/'+first['id']
        self.assertEqual(request('POST',job+'/cancel')['status'],'STOPPED')
        request('GET',job+'/download?file_id=bad',code=404)
        scheduled=request('POST',run,form('input_files'),202)
        job='/api/v1/jobs/'+scheduled['id']
        self.assertEqual(request('GET',job)['status'],'IN_PROGRESS')
        ready=request('GET',job)
        self.assertEqual(ready['status'],'COMPLETED')
        request('GET',job+'/download?file_id=bad',code=404)
        output=ready['output_node_files'][0]
        path=job+'/download?file_id='+output['file_id']
        request('GET',path+'&node_id=wrong',code=404)
        self.assertEqual(request('GET',path)[0]['text'],'Example')
        self.assertEqual(adapter.events[-6]['entry']['response']['status'],'SCHEDULED')
        self.assertEqual(adapter.rpc.call_count,2)
        self.assertNotIn('content_base64',json.dumps(adapter.events))
        self.assertEqual(adapter.destroy()['removed'],2)

    def test_document_worker_rejects_cross_run_input_and_unverified_cleanup(self):
        from native_unstructured import Unstructured
        from unittest.mock import Mock
        job=server.Job('test')
        job.machine='this-job'
        with patch.object(server,'ib',return_value={'exitCode':0,'stdout':'{"removed":false}'}) as command:
            with self.assertRaises(RuntimeError):
                job.document({'name':'untrusted.txt'})
            self.assertEqual(command.call_args.args[1],job.machine)
            self.assertNotIn('untrusted',command.call_args.args[-1])
        adapter=Unstructured()
        adapter.rpc=Mock()
        with self.assertRaises(ValueError):
            adapter.begin({'sources':[{'name':'Docs','type':'s3','config':{'access_key':'not-a-key'}}]})
        adapter.rpc.assert_not_called()

    def test_parser_is_readable_as_unprivileged_user_after_private_extraction(self):
        dockerfile=(Path(__file__).parent/'vm/parser/Dockerfile').read_text()
        self.assertIn('COPY --chmod=0444 worker.py /worker.py',dockerfile)
        self.assertIn('USER 65534:65534',dockerfile)

    def test_failed_parser_still_verifies_cleanup_and_keeps_logs_private(self):
        from vm import native_document
        from native_unstructured import Unstructured
        import subprocess
        from unittest.mock import Mock
        for error,reason in [(subprocess.CalledProcessError(2,'docker',stderr=b'private'),'worker_exit'),
                             (subprocess.TimeoutExpired('docker',13),'worker_timeout'),
                             (Mock(stdout=b'private malformed'),'worker_output')]:
            with patch.object(native_document.subprocess,'run',side_effect=[error,Mock(),Mock(stdout=b'')]) as cmd:
                result=native_document.partition({'name':'demo.csv'})
                self.assertEqual(result,{'removed':True,'failure':reason})
                self.assertEqual(cmd.call_args_list[1].args[0][1:3],['rm','-f'])
                self.assertEqual(cmd.call_args_list[2].args[0][1],'ps')
            job=server.Job('test')
            job.machine='only-this-machine'
            adapter=Unstructured()
            adapter.rpc=job.document
            with patch.object(server,'ib',return_value={'exitCode':0,'stdout':json.dumps(result)}):
                with self.assertRaises(RuntimeError):
                    adapter.parse({})
            self.assertEqual(adapter.destroy()['removed'],1)
            self.assertEqual(job.audit['document_failure'],reason)
            self.assertTrue(job.error)

    def test_supabase_http_and_mcp_share_one_scoped_worker(self):
        from native_supabase import Supabase
        data = Supabase()
        calls = []
        def worker(request):
            calls.append(request)
            if request['op'] in ('begin','snapshot'):
                return {'tables':[]}
            if request['op']=='query':
                return {'rows':[{'checked':True}]}
            return {'removed':True}
        data.rpc=worker
        data.begin({'projects':[{'id':'isolated','sql':['select 1']}]})
        self.assertEqual(calls,[dict(op='begin',statements=['select 1'])])
        def post(path, message):
            raw=base64.b64encode(json.dumps(message).encode()).decode()
            return data.call(dict(method='POST',path=path,mime='application/json',body=raw))
        body={'query':'select 1','read_only':True}
        self.assertEqual(post('/v1/projects/wrong/database/query',body)[0],404)
        self.assertEqual(post('/v1/projects/isolated/database/query',dict(body,connection='production'))[0],400)
        msg=dict(id=1,jsonrpc='2.0',method='tools/call',
                 params=dict(name='execute_sql',arguments={'query':'select 1','project_id':'other'}))
        self.assertIn('error',post('/mcp',msg)[1])
        self.assertEqual(len(calls),1)
        self.assertEqual(post('/v1/projects/isolated/database/query',body)[1],[{'checked':True}])
        msg['params']['arguments']['project_id']='isolated'
        self.assertFalse(post('/mcp?read_only=true',msg)[1]['result']['isError'])
        self.assertEqual(calls[-1],calls[-2])
        self.assertEqual(data.snapshot(),data.initial)
        self.assertTrue(data.destroy()['removed'])
        with self.assertRaises(RuntimeError):
            post('/mcp',msg)
        with self.assertRaises(ValueError):
            data.begin({'projects':[{'connectionString':'forbidden'}]})

    def test_supabase_download_retry_never_changes_image_digest(self):
        from vm import native_db
        import subprocess
        from unittest.mock import Mock
        with patch.object(native_db,'docker',return_value=Mock(returncode=1)), \
                patch.object(native_db.subprocess,'run',side_effect=[subprocess.TimeoutExpired('pull',45),None]) as pull:
            source=native_db.pull()
        self.assertEqual(source,native_db.SOURCES[1])
        self.assertEqual([c.args[0][2] for c in pull.call_args_list],list(native_db.SOURCES[:2]))
        self.assertEqual(len({s.split('@')[1] for s in native_db.SOURCES}),1)
        with patch.object(native_db,'docker',return_value=Mock(returncode=0)), \
                patch.object(native_db.subprocess,'run') as network:
            self.assertEqual(native_db.pull(),native_db.SOURCES[0])
            network.assert_not_called()

    def test_worker_input_is_never_part_of_a_shell_command(self):
        job=server.Job('test')
        job.machine='this-job'
        payload={'op':'query','sql':"select 'a quoted string'"}
        with patch.object(server,'ib',return_value={'exitCode':0,'stdout':'{"rows":[]}'} ) as command:
            self.assertEqual(job.database(payload),{'rows':[]})
            self.assertEqual(command.call_args.args[1],job.machine)
            self.assertNotIn('quoted',command.call_args.args[-1])
            self.assertEqual(json.loads(command.call_args.kwargs['payload']),payload)

    def test_all_native_resources_are_reaped_after_one_cleanup_error(self):
        import session
        from unittest.mock import Mock
        job=session.Session()
        first,second=Mock(),Mock()
        second.destroy.return_value={'removed':True}
        first.destroy.side_effect=RuntimeError('already failed')
        job.adapters={'stripe':first,'supabase':second}
        with patch.object(job.twins,'destroy',return_value={'deleted':True}) as cleanup, self.assertRaises(RuntimeError):
            job.destroy()
        self.assertEqual(job.cleanup,{'native':{'stripe':{'verified':False},'supabase':{'removed':True}},'deleted':True})
        second.destroy.assert_called_once()
        cleanup.assert_called_once()

    def test_retryable_services_receive_only_the_idempotency_digest(self):
        twins = Twins()
        twins.record = {'services':{'loops':{'base_path':'/loops'},'slack':{'base_path':'/slack'}},'agent_token':'agent'}
        req = dict(service='loops',path='/api/v1/events/send',method='POST',body='e30=',mime='application/json',
                   idempotency='private-value')
        with patch.object(twins,'request',return_value=(200,{},{})) as send:
            twins.call(req)
            self.assertEqual(send.call_args.kwargs, {'retry_digest':hashlib.sha256(b'private-value').hexdigest()})
            self.assertNotIn('private-value',str(send.call_args))
            twins.record['services']['resend']={'base_path':'/resend'}
            twins.call(dict(req,service='resend',path='/emails',idempotency='a'*256))
            self.assertEqual(send.call_args.kwargs,{'retry_digest':hashlib.sha256(b'a'*256).hexdigest()})
            twins.call(dict(req,service='resend',path='/emails',idempotency='a'*257))
            self.assertEqual(send.call_args.kwargs,{'retry_digest':''})
            twins.call(dict(req,service='slack'))
            self.assertFalse(send.call_args.kwargs)

    def test_only_dropbox_accepts_printable_file_arguments(self):
        twins=Twins()
        twins.record={'services':{'dropbox':{'base_path':'/dropbox'},'slack':{'base_path':'/slack'}},'agent_token':'agent'}
        req=dict(service='dropbox',method='POST',path='/2/files/upload',body='AAH/',mime='application/octet-stream',
                 dropbox_arg=json.dumps({'path':'/Document.bin'}))
        with patch.object(twins,'request',return_value=(200,{},{})) as send:
            twins.call(req)
            self.assertEqual(send.call_args.kwargs,{'dropbox_arg':req['dropbox_arg']})
            twins.call(dict(req,service='slack'))
            self.assertFalse(send.call_args.kwargs)
            for bad in ['file\r\nInjected: yes','x'*4096,None]:
                twins.call(dict(req,dropbox_arg=bad))
                self.assertEqual(send.call_args.kwargs,{'dropbox_arg':'invalid'})

    def test_no_admin_or_cross_service(self):
        twins = Twins()
        twins.record = {'services':{'slack':{'base_path':'/slack'}},'agent_token':'agent'}
        request = dict(service='slack',path='/chat.postMessage',method='POST',body='e30=',mime='application/json')
        for bad in [dict(service='gmail'),dict(path='//host'),dict(path='/../owner'),dict(path='/%2e%2e/manage'),dict(path='/__standin/state')]:
            with self.assertRaises(ValueError):
                twins.call({**request,**bad})
        with patch.object(twins,'request',return_value=(200,{},{})) as send:
            twins.call(request)
            send.assert_called_once_with('POST','/slack/chat.postMessage','agent',b'{}','application/json')
        twins.sealed = True
        with self.assertRaises(ValueError):
            twins.call(request)

    def test_failure_still_reaps_only_own_box(self):
        job = server.Job('test')
        box = dict(id='one',name='edd-'+job.id[:18],metadata={'genesis':job.id})
        calls = []
        def ib(*args,**kwargs):
            calls.append(args)
            if args[0]=='create':
                return box
            if args[0]=='exec':
                raise RuntimeError('simulated timeout')
            if args[0]=='ls':
                return [dict(id='other',name='unrelated')] + ([] if any(c[0]=='rm' for c in calls) else [box])
        with patch.object(server,'ib',ib), patch.object(server,'pack',return_value=b'x'), patch.object(server.time,'sleep'):
            job.run(b'input')
        self.assertIn(('rm','one','--yes'),calls)
        self.assertEqual(job.stage,'failed')
        self.assertTrue(job.audit['machine_deleted'])
        self.assertIn('--delete-after',calls[0])
        self.assertIsNone(job.vm)

    def test_inspect_pages_and_confirm_deletion(self):
        twins = Twins()
        twins.root = '/v1/runs/test'
        twins.record = dict(id='test',owner_token='owner')
        with patch.object(twins,'request',side_effect=[(200,dict(events=[{}]*50,next_after=50)),
              (200,dict(events=[{}])),(200,dict(services={})),(204,None),(404,{})]) as http:
            result = twins.finish()
            self.assertEqual(len(result['events']),51)
            self.assertTrue(twins.sealed)
            self.assertEqual(twins.destroy()['read_after_delete'],404)
            self.assertTrue(all(c.args[2]=='owner' for c in http.call_args_list))

    def test_recording_round_trip_above_old_file_limit(self):
        from vm import vm
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rel = Path('harbor/trial/agent/desktop.mp4')
            movie = root/'logs'/rel
            movie.parent.mkdir(parents=True)
            with movie.open('wb') as stream:
                stream.truncate((32 << 20) + 1)
            archive = root/'result.tgz'
            vm.package_result(root/'logs', archive, dict(desktop=True, harbor_exit=0))
            hosted_client.receive(archive.read_bytes(), root/'received', 1, desktop=True)
            receipt = json.loads((root/'received/attempt-1/remote/instabox.json').read_text())
            self.assertEqual((root/'received'/rel).stat().st_size, movie.stat().st_size)
            self.assertEqual(receipt['recording']['sha256'], hashlib.sha256(movie.read_bytes()).hexdigest())

    def test_recording_must_match_the_trial_receipt(self):
        for version in ('absent', 'empty', 'corrupted', 'legacy'):
            with self.subTest(version=version), tempfile.TemporaryDirectory() as directory:
                receipt = dict(harbor_exit=0)
                if version == 'corrupted':
                    receipt.update(recording={'sha256':'0'*64})
                files = {'instabox.json':json.dumps(receipt).encode()}
                if version != 'absent':
                    files['harbor/trial/agent/desktop.mp4'] = b'' if version == 'empty' else b'movie'
                data = io.BytesIO()
                with tarfile.open(fileobj=data, mode='w:gz') as tar:
                    for name, body in files.items():
                        info = tarfile.TarInfo(name)
                        info.size = len(body)
                        tar.addfile(info, io.BytesIO(body))
                if version == 'legacy':
                    hosted_client.receive(data.getvalue(), Path(directory), 1, desktop=True)
                else:
                    with self.assertRaisesRegex(RuntimeError, 'recording'):
                        hosted_client.receive(data.getvalue(), Path(directory), 1, desktop=True)

    def test_step_recording_survives_execution_and_cleanup_failures_without_grades(self):
        from vm import vm
        for failure in ('none', 'execution', 'cleanup', 'bad checksum'):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                rel = Path('harbor/trial/steps/final/agent/desktop.mp4')
                movie = root/'logs'/rel
                movie.parent.mkdir(parents=True)
                movie.write_bytes(b'movie')
                checksum = hashlib.sha256(movie.read_bytes()).hexdigest()
                movie.with_suffix('.json').write_text(json.dumps(dict(bytes=5,
                    sha256='0'*64 if failure=='bad checksum' else checksum)))
                archive = root/'result.tgz'
                vm.package_result(root/'logs', archive, dict(desktop=True, harbor_exit=int(failure=='execution')))
                opts = dict(desktop=True,diagnostics=root,job_error='cleanup' if failure=='cleanup' else None)
                if failure=='none':
                    hosted_client.receive(archive.read_bytes(), root/'received', 1, **opts)
                    self.assertEqual((root/'received'/rel).read_bytes(), b'movie')
                else:
                    with self.assertRaisesRegex(RuntimeError, 'cleanup|execution failed|capture receipt'):
                        hosted_client.receive(archive.read_bytes(), root/'received', 1, **opts)
                    if failure!='bad checksum':
                        self.assertEqual((root/'desktop.mp4').read_bytes(), b'movie')
                        self.assertEqual(json.loads((root/'desktop.json').read_text())['sha256'], checksum)
                    else:
                        self.assertFalse((root/'desktop.mp4').exists())

    def test_rejects_forged_results(self):
        for name in ('../foo','/tmp/evil','harbor/job/../../../x','link','instabox.json'):
            with self.subTest(name=name),tempfile.TemporaryDirectory() as folder:
                buf = io.BytesIO()
                with tarfile.open(fileobj=buf,mode='w:gz') as tar:
                    for file,data in [(name,b'{"harbor_exit":0,"hosted":["gmail"]}'),('twins.json',b'{}')]:
                        meta = tarfile.TarInfo(file)
                        if file=='link':
                            meta.type=tarfile.SYMTYPE
                            meta.linkname='/tmp/evil'
                        meta.size=len(data)
                        tar.addfile(meta,io.BytesIO(data))
                with self.assertRaises((ValueError,RuntimeError)):
                    hosted_client.receive(buf.getvalue(),Path(folder),1,'abcd')


if __name__=='__main__':
    unittest.main()
