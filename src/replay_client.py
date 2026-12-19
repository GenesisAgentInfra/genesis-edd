"""Immutable local replay cache. Only explicit capture and fetch perform network I/O."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

HERE = Path(__file__).resolve().parent

# Resolve siblings from the installed client, never from the project or PYTHONPATH.
_file_spec = importlib.util.spec_from_file_location('cloud_files', HERE/'cloud_files.py')
files = importlib.util.module_from_spec(_file_spec)
_file_spec.loader.exec_module(files)
sys.path.insert(0, str(HERE.parent/'skills/write-eval/scripts'))
from web_capture import capture, validate, encode, read_public, MAX_BYTES, _origin, _path

DIGEST = re.compile('[a-f0-9]{64}')
INPUT_BYTES = 3 << 20


class ReplayError(ValueError):
    pass


def need(ok, message):
    if not ok:
        raise ReplayError(message)


def unique(pairs):
    obj = dict(pairs)
    need(len(obj) == len(pairs), 'Repeated JSON field in replay input.')
    return obj


def read(file, limit):
    with files.read_file(file) as stream:
        info = os.fstat(stream.fileno())
        need(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, 'Expected a bounded regular file.')
        raw = stream.read(limit + 1)
        need(len(raw) == info.st_size, 'Replay file changed while being read.')
        return raw


def load(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique)


def create(file, data):
    """Publish complete bytes without clobbering an existing file or following a link."""
    stage = tempfile.NamedTemporaryFile(dir=file.parent, delete=False)
    temp = Path(stage.name)
    try:
        with stage:
            stage.write(data)
            stage.flush()
            os.fsync(stage.fileno())
        os.link(temp, file)
    finally:
        temp.unlink(missing_ok=True)


def review(value, digest=None, origin=None):
    validate(value)
    raw = encode(value)
    actual = hashlib.sha256(raw).hexdigest()
    need(digest is None or digest == actual, 'Web Replay digest mismatch.')
    need(origin is None or origin == value['origin'], 'The snapshot belongs to another origin.')
    return dict(digest=actual, origin=value['origin'], paths=[p['path'] for p in value['pages']],
                mode='frozen', live=False)


def cached(file, digest, origin=None):
    raw = read(file, MAX_BYTES)
    value = load(raw)
    need(encode(value) == raw, 'Noncanonical cached replay.')
    return value, review(value, digest, origin)


def store(folder, snapshot, info):
    file = folder / (info['digest'] + '.json')
    try:
        create(file, encode(snapshot))
        return 'created'
    except FileExistsError:
        cached(file, info['digest'], info['origin'])
        return 'reused'


def verify_seed(seed):
    need(isinstance(seed, dict) and set(seed) == {'collections'}, 'Expected a data-only Web Replay seed.')
    rows = seed['collections']
    need(isinstance(rows, dict) and set(rows) == {'pages', 'snapshot'} and
         isinstance(rows['snapshot'], list) and len(rows['snapshot']) == 1, 'Missing frozen snapshot. Use replay prepare.')
    pin = rows['snapshot'][0]
    need(isinstance(pin, dict) and set(pin) == {'origin', 'digest'} and isinstance(pin['digest'], str)
         and DIGEST.fullmatch(pin['digest']), 'Invalid Web Replay pin.')
    return review(dict(version=1, origin=pin['origin'], pages=rows['pages']), pin['digest'])


def run(args):
    action = args['action']
    if action == 'verify-seed':
        return verify_seed(args.get('seed'))
    folder = Path(args.get('cache') or Path.home()/'.cache'/'genesis-edd'/'web-replay')
    if action == 'capture':
        need(args.get('approved') is True, 'Only capture approved public or synthetic inputs. Pass --approved.')
    if action in ('capture', 'fetch'):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if action == 'find':
        _origin(args.get('origin'))
        required = set(args.get('path', []))
        for target in required:
            _path(target)
        if not os.path.lexists(folder):
            return dict(origin=args['origin'], snapshots=[], invalid_entries=0)
    need(not files.linked(folder) and folder.is_dir(), 'Replay cache missing. Capture or fetch an approved snapshot first.')
    origin = args.get('origin')
    digest = args.get('digest')
    if action == 'capture':
        if 'input' in args:
            need('origin' not in args and 'path' not in args, 'Choose --input or explicit public paths.')
            source = load(read(args['input'], INPUT_BYTES))
        else:
            need(origin and args.get('path'), 'Pass --input or --origin with each approved --path.')
            source = read_public(origin, args['path'])
        value = capture(source)
        info = review(value)
        return dict(info, cache=store(folder, value, info))
    _origin(origin)
    if action == 'find':
        matches = []
        skipped = 0
        for file in sorted(folder.glob('*.json')):
            if not DIGEST.fullmatch(file.stem):
                continue
            try:
                _, info = cached(file, file.stem)
            except (OSError, ValueError, TypeError, RecursionError):
                skipped += 1
                continue
            if info['origin'] == origin and required.issubset(info['paths']):
                matches.append(dict(digest=file.stem, pages=len(info['paths'])))
        return dict(origin=origin, snapshots=matches, invalid_entries=skipped)
    need(isinstance(digest, str) and DIGEST.fullmatch(digest), 'Pass an exact lowercase SHA-256 with --digest.')
    file = folder / (digest + '.json')
    if action == 'fetch' and not os.path.lexists(file):
        sys.path.insert(0, str(HERE))
        from hosted_client import request
        try:
            value = request('GET', '/v1/replays/' + digest)
        except Exception:
            raise ReplayError('Snapshot unavailable. Check the run ticket and the approved registry.') from None
        info = review(value, digest, origin)
        return dict(info, cache=store(folder, value, info))
    need(action in ('prepare', 'inspect', 'fetch'), 'Unknown Web Replay operation.')
    need(file.exists(), 'Snapshot missing from local cache. Use replay fetch with the approved digest.')
    value, info = cached(file, digest, origin)
    need(all(path in info['paths'] for path in args.get('path', [])),
         'A required GET target is absent. Include the exact query in the approved capture.')
    if action == 'prepare':
        need(args.get('world'), 'Pass --world with a new output file.')
        world = load(read(args['base'], INPUT_BYTES)) if 'base' in args else {'seed': {}}
        need(isinstance(world, dict) and set(world) == {'seed'} and isinstance(world['seed'], dict)
             and 'web-replay' not in world['seed'], 'Expected a starting world without an existing web-replay seed.')
        world['seed']['web-replay'] = dict(pages=value['pages'], snapshot=[dict(origin=origin, digest=digest)])
        target = Path(args['world'])
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            create(target, encode(world) + b'\n')
        except FileExistsError:
            raise ReplayError('World already exists. Choose a new output path.') from None
    return dict(info, cache='reused')


if __name__ == '__main__':
    try:
        raw = sys.stdin.buffer.read(INPUT_BYTES + 1)
        need(len(raw) <= INPUT_BYTES, 'Replay request too large.')
        result = run(load(raw))
        print(json.dumps(dict(ok=True, result=result)))
    except ReplayError as exc:
        print(json.dumps(dict(ok=False, error=str(exc))))
    except (OSError, TypeError, KeyError, ValueError, RecursionError, OverflowError):
        # Avoid printing unreviewed page text, credentials, filenames or URLs.
        print(json.dumps(dict(ok=False, error='Replay rejected. Check public origin, input safety, snapshot integrity and file permissions.')))
