"""Index a trusted supervisor evidence directory offline. Never edit the recording.

The checksum binds the movie to its receipt. It cannot authenticate the witness
or prove human input, page visibility or successful completion of a task.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from browser_witness import _MAX_EVENTS, _PRIVATE, _approved_origin


# Permit colons only in a final, literal resource URN with a decimal ID.
_RESOURCE = re.compile(r'[\w./~ -]*/urn:[a-z][a-z0-9-]{0,15}:[a-z][a-z0-9-]{0,23}:[0-9]{1,20}/?')
_TIMING = ('Approximate playback seconds. The supervisor started its clock after the first '
           'encoded frame. Estimated lead-in is movie duration minus capture time, at least zero.')


def _require(ok):
    if not ok:
        raise ValueError('Invalid or incomplete browser recording evidence')


def _measurement(root):
    data = json.loads((root / 'desktop.json').read_bytes())
    _require(isinstance(data, dict) and data.get('black_display') is False
             and all(type(data.get(k)) is int and data[k] > 0
                     for k in ('width', 'height', 'frames', 'bytes', 'start_ns', 'end_ns'))
             and all(type(data.get(k)) in (int, float) and 0 < data[k] < 2**63
                     for k in ('duration_seconds', 'capture_seconds')))
    span = (data['end_ns'] - data['start_ns']) / 1e9
    # Use the same quarter-second recorder tolerance as browser_access.
    _require(0 < span <= data['capture_seconds'] + .25 and data['duration_seconds'] >= .001
             and data['duration_seconds'] + .25 >= data['capture_seconds'])
    digest = hashlib.sha256()
    with (root / 'desktop.mp4').open('rb') as movie:
        _require(movie.read(8)[4:] == b'ftyp')
        movie.seek(0)
        for chunk in iter(lambda: movie.read(1024 * 1024), b''):
            digest.update(chunk)
        _require(movie.tell() == data['bytes'] and digest.hexdigest() == data.get('sha256'))
    return data


def _public(raw, origins):
    _require(isinstance(raw, str) and 0 < len(raw) <= 8192)
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    origin = parts.scheme + '://' + parts.netloc
    path = unquote(parts.path)
    resource = raw == origin + path and _RESOURCE.fullmatch(path)
    if (origin not in origins or len(parts.path) > 512 or _PRIVATE.search(path.replace(':', '/'))
            or not (resource or re.fullmatch(r'[\w./~ -]*', path)) or '..' in path.split('/')
            or re.search(r'(?i)/(?:log[-_]?in|sign[-_]?in|password|token|auth)\b', path)
            or not raw.startswith(origin + parts.path)):
        return None
    return origin + (parts.path or '/')


def index(root):
    data = _measurement(root)
    duration = data['duration_seconds']
    lead = max(0, duration - data['capture_seconds'])
    start, end = data['start_ns'] / 1e9, data['end_ns'] / 1e9
    meta = json.loads((root / 'browser-meta.json').read_bytes())
    _require(isinstance(meta, dict) and meta.get('error', True) is None and meta.get('truncated') is False
             and isinstance(meta.get('origins'), list) and meta['origins']
             and all(map(_approved_origin, meta['origins'])))
    events = json.loads((root / 'browser.json').read_bytes())
    _require(isinstance(events, list) and len(events) <= _MAX_EVENTS)
    chapters, pending, tabs = [], {}, {}
    previous = start
    for event in events:
        _require(isinstance(event, dict))
        at, tab, kind = event.get('at'), event.get('tab'), event.get('kind')
        _require(type(at) in (int, float) and previous <= at <= end
                 and isinstance(tab, str) and 0 < len(tab) <= 128)
        previous = at
        raw = event.get('url')
        url = _public(raw, meta['origins'])
        if kind == 'snapshot':
            continue
        # Only the latest document transaction on this tab may supply facts.
        # Match before stripping queries. A history update never inherits them.
        facts = pending.pop(tab, {})
        if kind == 'request':
            _require('userGesture' not in event or type(event['userGesture']) is bool)
            pending[tab] = {'url': raw, 'userGesture': event.get('userGesture')}
            continue
        if kind == 'response':
            status = event.get('status')
            _require(type(status) is int and 100 <= status < 600)
            pending[tab] = {'url': raw, 'status': status}
            if facts.get('url') == raw and 'userGesture' in facts:
                pending[tab]['userGesture'] = facts['userGesture']
            continue
        if kind == 'activation':
            _require(event.get('reason') == 'anchorClick')
            destination = _public(event.get('destination'), meta['origins'])
            if not destination:
                continue
            detail = dict(destination=destination)
        else:
            mode = event.get('mode')
            _require(kind == 'navigation' and mode in ('initial', 'document', 'sameDocument'))
            detail = dict(mode=mode)
            if mode == 'document' and facts.get('url') == raw:
                for key in ('status', 'userGesture'):
                    if facts.get(key) is not None:
                        detail[key] = facts[key]
        if url:
            chapters.append(dict(seconds=min(duration, round(at - start + lead, 3)),
                                 tab=tabs.setdefault(tab, len(tabs) + 1), kind=kind, url=url, **detail))
    return dict(sha256=data['sha256'], duration_seconds=duration, timing=_TIMING,
                estimated_lead_seconds=round(lead, 3), chapters=chapters)


def _timestamp(ms):
    hours, rest = divmod(ms, 3600000)
    minutes, rest = divmod(rest, 60000)
    return f'{hours:02}:{minutes:02}:{rest // 1000:02}.{rest % 1000:03}'


def _caption(chapter):
    host = urlsplit(chapter['url']).netloc
    if chapter['kind'] == 'activation':
        target = urlsplit(chapter['destination']).netloc
        action = 'Link activation' + (' to ' + target if target != host else '')
    else:
        action = {'initial': 'Initial page', 'sameDocument': 'In-page navigation',
                  'document': 'Navigation'}[chapter['mode']]
        if 'status' in chapter:
            action += f" HTTP {chapter['status']}"
    return host, action


def webvtt(report):
    lines = ['WEBVTT', '', 'NOTE ' + report['timing'], '']
    limit = int(report['duration_seconds'] * 1000)
    # Group near-simultaneous events into one short cue, shown once observed.
    # JSON keeps each original timestamp, full public path and request flag.
    groups = []
    for chapter in reversed(report['chapters']):
        start = min(round(chapter['seconds'] * 1000), limit - 1)
        if not groups or groups[-1][0] - start >= 500:
            groups.append((start, []))
        groups[-1][1].append(_caption(chapter))
    groups.reverse()
    for i, (start, group) in enumerate(groups):
        following = groups[i + 1][0] if i + 1 < len(groups) else limit
        end = min(start + 2500, following)
        group.reverse()
        host = group[0][0]
        if len(group) > 3:
            label = f'{len(group)} browser events'
        elif all(site == host for site, _ in group):
            label = host + ' | ' + ' · '.join(action for _, action in group)
        else:
            label = ' · '.join(site + ' ' + action for site, action in group)
        lines.extend([f'{_timestamp(start)} --> {_timestamp(end)}', label, ''])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('evidence_dir', type=Path)
    parser.add_argument('--vtt', action='store_true', help='Print WebVTT instead of JSON')
    args = parser.parse_args()
    try:
        report = index(args.evidence_dir)
        print(webvtt(report) if args.vtt else json.dumps(report, indent=2))
    except (OSError, ValueError, RecursionError, OverflowError):
        parser.error('Missing, inconsistent or incomplete browser recording evidence')


if __name__ == '__main__':
    main()
