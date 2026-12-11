import base64
import hashlib
import hmac
import io
import json
import json
import os
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import server
from twins import Twins
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'src'))
import hosted_client


class RunnerTests(unittest.TestCase):
    @patch.dict(os.environ,{'RUNNER_SIGNING_KEY':'k'*64})
    def test_access(self):
        for delta,ok in [(60,True),(-1,False)]:
            stamp = str(int(time.time()+delta))+'.'+'a'*32
            sig = hmac.new(b'k'*64,stamp.encode(),hashlib.sha256).hexdigest()
            self.assertEqual(server.authorized(stamp+'.'+sig),ok)
            self.assertFalse(server.authorized(stamp+'.'+'a'*64))
        self.assertFalse(server.authorized(''))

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
