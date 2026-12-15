"""Container-only recorder. No proxies, redirects, application logs or host ports."""
import http.client
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import time
from urllib.parse import urlencode


def exchange(api, timeout, line=None):
    ready = line is None
    method = 'GET' if ready else api['method']
    path = api['readyPath'] if ready else api['path']
    body = None
    if not ready:
        if method == 'GET':
            query = json.loads(line)
            if not isinstance(query, dict):
                raise ValueError('GET expects a JSON object')
            if query:
                path += ('&' if '?' in path else '?') + urlencode(query, doseq=True)
        else:
            body = line.encode('utf-8')
    connection = http.client.HTTPConnection('127.0.0.1', api['port'], timeout=timeout)
    try:
        connection.request(method, path, body=body, headers={'Content-Type': 'application/json', 'Accept': 'application/json'})
        response = connection.getresponse()
        data = b'' if ready else response.read(1048577)
        if len(data) > 1048576:
            raise ValueError('response too large')
        return response.status, data.decode('utf-8')
    finally:
        connection.close()


def run(source, api, command):
    record = runpy.run_path('/opt/record.py')
    evidence = record['evidence_dir'](Path('/evidence/replies'))
    uid = 65534
    lines = json.loads(Path(source).read_bytes())
    os.unlink(source)
    with socket.socket() as probe:
        try:
            probe.bind(('127.0.0.1', api['port']))
        except OSError:
            return 2
    try:
        server = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL, env={**os.environ, 'HOME': '/tmp'},
                                  preexec_fn=lambda: record['become'](uid, uid))
    except (OSError, subprocess.SubprocessError):
        return 3
    try:
        deadline = time.monotonic() + api.get('readyTimeoutSeconds', 30)
        while True:
            if server.poll() is not None:
                return 7
            left = deadline - time.monotonic()
            if left <= 0:
                return 4
            try:
                status, _ = exchange(api, min(left, 2))
                if 200 <= status < 300:
                    break
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(0.1)
        for line in lines:
            started = record['now']()
            if server.poll() is not None:
                return 7
            try:
                status, body = exchange(api, api.get('requestTimeoutSeconds', 30), line)
            except TimeoutError:
                return 6
            except (ValueError, OSError, http.client.HTTPException):
                return 7 if server.poll() is not None else 5
            record['write_record'](evidence, dict(argv=command, cwd=os.getcwd(), uid=uid, gid=uid,
                started_at=started, finished_at=record['now'](), signal=None, stdin=line, stdout=body,
                stderr='', exit_status=0 if 200 <= status < 300 else 1,
                http_status=status, http_method=api['method'], http_path=api['path']))
        return 0 if server.poll() is None else 7
    finally:
        record['kill_leftovers'](uid, uid)
        server.wait(timeout=5)


if __name__ == '__main__':
    sys.exit(run(sys.argv[1], json.loads(sys.argv[2]), sys.argv[3:]))
