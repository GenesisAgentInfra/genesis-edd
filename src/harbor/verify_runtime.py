"""Technical probe, plus an optional standalone expectation. Never publish payloads."""
import hashlib
import json
from pathlib import Path


def reject_constant(value):
    raise ValueError(value)


def check(reply, expected):
    http = expected.get('http')
    started = ((http is not None or reply.get("exit_status") == 0) and reply.get("signal") is None
               and reply.get("argv") == expected["start"] and reply.get("cwd") == expected["cwd"]
               and hashlib.sha256(reply["stdin"].encode()).hexdigest() == expected["input"])
    if not started:
        return False, False
    if http and (reply.get('http_method') != http['method'] or reply.get('http_path') != http['path']
                 or not 200 <= reply.get('http_status', 0) < 300 or reply.get('exit_status') != 0):
        return True, False
    try:
        json.loads(reply["stdout"], parse_constant=reject_constant)
    except (ValueError, TypeError, KeyError):
        return True, False
    return True, True


def probe_failure(reply, checks):
    """Return only a closed rule and index, never response data."""
    missing = object()

    def lookup(path):
        value = reply
        if path != '$':
            for part in path.split('.'):
                value = value.get(part, missing) if isinstance(value, dict) else missing
        return value

    types = {str: 'string', int: 'number', float: 'number', bool: 'boolean',
             dict: 'object', list: 'array', type(None): 'null'}
    for index, (path, expected) in enumerate(checks.get('fields', {}).items()):
        value = lookup(path)
        if value is missing:
            return f'missing:{index}'
        if types.get(type(value)) != expected:
            return f'type:{index}'
    for index, path in enumerate(checks.get('absent', [])):
        if lookup(path) is not missing:
            return f'present:{index}'
    for index, path in enumerate(checks.get('ready', [])):
        if lookup(path) is not True:
            return f'not_ready:{index}'
    return None


def matches(value, expected):
    """Object subset, ordered exact arrays and JSON scalars (true is not 1)."""
    if isinstance(expected, dict):
        return isinstance(value, dict) and all(k in value and matches(value[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return isinstance(value, list) and len(value) == len(expected) and all(matches(a, b) for a, b in zip(value, expected))
    return isinstance(value, bool) == isinstance(expected, bool) and value == expected


def service_status(ledger):
    # The server creates an empty ledger before it becomes healthy. Its
    # healthcheck never appears there. A missing ledger is not an empty one.
    state = 'ready'
    try:
        with ledger.open(encoding='utf-8') as stream:
            for line in stream:
                request = json.loads(line)
                status = request['status']
                if not isinstance(status, int) or not 100 <= status <= 599:
                    return 'evidence'
                if status in (401, 403):
                    return 'auth'
                if status >= 500:
                    return 'provider'
                # A matched route can legitimately return 404. MCP has no
                # numeric route index even when it matched.
                if request.get('response') == {'error': 'no stand-in route'}:
                    return 'route'
                state = 'observed'
    except (OSError, ValueError, KeyError, TypeError):
        return 'evidence'
    return state


if __name__ == "__main__":
    expected = json.loads(Path(__file__).with_name("checks.json").read_text())
    reply = json.loads(Path("/evidence/replies/0001.json").read_text())
    started, replied = check(reply, expected)
    results = [{"id": key, "result": "pass" if ok else "fail", "evidence": key}
               for key, ok in [("start", started), ("reply", replied)]]
    if 'probeChecks' in expected:
        failure = probe_failure(json.loads(reply['stdout']), expected['probeChecks']) if replied else 'reply'
        results.append({'id': 'shape', 'result': 'fail' if failure else 'pass', 'evidence': failure or 'shape'})
    if 'expect' in expected:
        ok = replied and matches(json.loads(reply['stdout']), expected['expect'])
        results.append({'id': 'expect', 'result': 'pass' if ok else 'fail', 'evidence': 'json-match'})
    for service in expected.get('services', []):
        if service == 'edd-model':
            usage = model_report(expected['model'])
            state = 'evidence' if usage is None else 'observed' if usage['requests'] else 'ready'
        else:
            state = service_status(Path('/evidence/services') / f'{service}.jsonl')
        results.append({'id': f'service-{service}', 'result': 'pass' if state in ('ready', 'observed') else 'fail',
                        'evidence': state})
    out = Path("/logs/verifier")
    (out / "check-results.json").write_text(json.dumps({"results": results}))
    (out / "reward.json").write_text(json.dumps({"reward": int(all(row['result'] == 'pass' for row in results))}))
