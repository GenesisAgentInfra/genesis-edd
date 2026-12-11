"""Opt-in live integration. Uses a new offline, disposable container, never a database URL."""
import base64
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from native_supabase import Supabase

SOURCE = Path(__file__).resolve().parent / 'vm/native_db.py'


def run(folder):
    shutil.copy2(SOURCE, folder/'native_db.py')
    cmd = [sys.executable,'-I','native_db.py']
    subprocess.run([*cmd,'prepare'],cwd=folder,timeout=210,check=True)

    def worker(operation):
        proc = subprocess.run(cmd,cwd=folder,capture_output=True,input=json.dumps(operation).encode(),
                              check=True,timeout=20)
        answer = json.loads(proc.stdout)
        assert 'failure' not in answer, answer.get('failure')
        return answer

    instance = Supabase()
    instance.rpc = worker
    statements = [
        'CREATE TABLE public.examples (id int PRIMARY KEY, visible boolean NOT NULL)',
        'ALTER TABLE public.examples ENABLE ROW LEVEL SECURITY',
        'CREATE POLICY examples_access ON public.examples TO edd_agent USING (visible) WITH CHECK (visible)',
        'INSERT INTO public.examples VALUES (1,true), (2,false)',
    ]
    try:
        instance.begin({'projects':[{'id':'isolatedproject','sql':statements}]})
        assert len(instance.initial['tables'][0]['rows'])==2

        def post(path, payload, expected):
            raw = base64.b64encode(json.dumps(payload).encode()).decode()
            status, answer, _ = instance.call(dict(method='POST',path=path,mime='application/json',body=raw))
            assert status == expected, (status, answer)
            return answer

        url = '/v1/projects/isolatedproject/database/query'
        assert post(url,{'query':'select id from examples'},201)==[{'id':1}]
        assert post(url,{'query':'insert into examples values (3,true) returning id'},201)==[{'id':3}]
        assert post(url,{'query':'insert into examples values (4,false)'},400)['code']=='42501'
        assert post(url,{'query':'delete from examples','read_only':True},400)['code']=='25006'
        assert post(url,{'query':'select 1; select 2'},400)['code']=='42601'
        assert post(url,{'query':'select * from pg_shadow'},400)['code']=='42501'
        mcp = dict(jsonrpc='2.0',id=1,method='tools/call',params=dict(name='execute_sql',
                   arguments={'query':'select id from public.examples order by id'}))
        result = post('/mcp',mcp,200)['result']
        assert not result['isError'] and json.loads(result['content'][0]['text'])==[{'id':1},{'id':3}]
        table = instance.snapshot()['tables'][0]
        assert table['rls_enabled'] and {r['id'] for r in table['rows']}=={1,2,3}
    finally:
        result = instance.destroy()
        assert result['removed']
        assert not (folder/'.db-config').exists()


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp))
    print('PASS: real Supabase Postgres, API, MCP, RLS, snapshot and removal')
