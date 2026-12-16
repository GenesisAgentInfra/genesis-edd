"""Read a bounded, aggregate report directly from the sealed sidecar."""
import http.client
import json
import os
import re


def model_report(binding=None):
    # The technical verifier checks the actual application variables and the
    # internal alias even if the probe did not invoke the chat route. Never
    # follow a URL from the environment or send a credential to the sidecar.
    host = 'edd-model'
    if binding is not None:
        host = binding.get('alias', host)
        path = binding.get('basePath', '/v1')
        if (not re.fullmatch(r'[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?', host)
                or path not in ('', '/v1')
                or os.environ.get(binding['env']) != f'http://{host}:8080{path}'
                or 'tokenEnv' in binding and os.environ.get(binding['tokenEnv']) != 'genesis-test-' + host):
            return None
    conn = http.client.HTTPConnection(host, 8080, timeout=3)
    try:
        conn.request('GET', '/__edd/usage')
        response = conn.getresponse()
        if response.status != 200:
            return None
        body = response.read(4097)
        if len(body) > 4096:
            return None
        return validated_usage(json.loads(body))
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        return None
    finally:
        conn.close()


def validated_usage(data):
    if not isinstance(data, dict) or set(data) != {'requests', 'user_messages', 'other', 'keysets'}:
        return None
    keys = data['keysets']
    if (not isinstance(keys, dict) or len(keys) > 32
            or not all(re.fullmatch('[0-9a-f]{64}', k) for k in keys)
            or not all(type(n) is int and 0 <= n < 2**53 for n in
                       [data['requests'], data['user_messages'], data['other'], *keys.values()])
            or sum(keys.values()) + data['other'] != data['user_messages']):
        return None
    return data
