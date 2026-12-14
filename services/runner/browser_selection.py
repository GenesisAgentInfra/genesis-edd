"""Correlate a single link selection in a complete, trusted browser witness stream.

The supervisor must reject capture errors and truncation before calling this helper.
This checks order and consistency. It cannot authenticate a supplied event stream,
distinguish query variants, prove human input, or establish a business outcome.
"""
from copy import deepcopy
from math import isfinite
from urllib.parse import urlsplit

from browser_witness import _MAX_EVENTS, _MAX_LINKS, _MAX_TEXT, _approved_origin


def _require(condition):
    if not condition:
        raise ValueError('Missing, ambiguous or inconsistent browser evidence')


def _origin(url):
    _require(type(url) is str and 0 < len(url) <= 1024)
    parts = urlsplit(url)
    origin = parts.scheme + '://' + parts.netloc
    _require(_approved_origin(origin) and parts.path.startswith('/') and len(parts.path) <= 512
             and url == origin + parts.path and '\\' not in url and not any(c.isspace() for c in url))
    return origin


def _validate(events):
    _require(type(events) is list and 0 < len(events) <= _MAX_EVENTS)
    previous = 0
    for event in events:
        _require(type(event) is dict and type(event.get('tab')) is str and 0 < len(event['tab']) <= 128)
        at = event.get('at')
        _require(type(at) in (int, float) and previous <= at < 2**63 and isfinite(at))
        previous = at
        _origin(event.get('url'))
        kind = event.get('kind')
        if kind == 'snapshot':
            links = event.get('anchors')
            _require(type(links) is list and len(links) <= _MAX_LINKS
                     and type(event.get('text')) is str and len(event['text']) <= _MAX_TEXT)
            for url in links:
                _origin(url)
            fields = {'text', 'anchors'}
        elif kind == 'activation':
            _require(event.get('reason') == 'anchorClick')
            _origin(event.get('destination'))
            fields = {'reason', 'destination'}
        elif kind == 'navigation':
            _require(event.get('mode') in ('initial', 'document', 'sameDocument'))
            fields = {'mode'}
        elif kind == 'request':
            _require(type(event.get('userGesture')) is bool)
            fields = {'userGesture'}
        elif kind == 'response':
            _require(type(event.get('status')) is int and 100 <= event['status'] < 600)
            fields = {'status'}
        else:
            raise ValueError('Unknown browser event')
        _require(event.keys() == {'kind', 'tab', 'at', 'url'} | fields)


def _document(events, url):
    _require([e['kind'] for e in events] == ['request', 'response', 'navigation'])
    request, response, navigation = events
    _require(all(e['url'] == url for e in events) and navigation['mode'] == 'document')
    status = response['status']
    _require(200 <= status < 300 and status not in (204, 205))
    return status, request['userGesture']


def select_link(events, *, listing, detail, anchor=None):
    """Return observed snapshots and activation, or raise ValueError.

    For a history API transition, status and statusUrl refer to the underlying
    listing document. No separate request gesture or HTTP result is inferred.
    A programmatic anchor navigation may have userGesture=False.
    """
    listing_origin = _origin(listing)
    detail_origin = _origin(detail)
    _require(listing != detail)
    if anchor is not None:
        _origin(anchor)
    _validate(events)
    matches = [e for e in events if e['kind'] == 'activation'
               and e['url'] == listing and e['destination'] == detail]
    _require(len(matches) == 1)
    activation = matches[0]
    tab = activation['tab']
    rows = [e for e in events if e['tab'] == tab]
    index = rows.index(activation)

    # Use the last rendered listing immediately before activation. A previous
    # visit to the same URL cannot supply a missing link on the selected page.
    _require(index >= 4)
    source = rows[index - 1]
    _require(source['kind'] == 'snapshot' and source['url'] == listing
             and source['text'].strip() and detail in source['anchors'])
    start = index
    while start and rows[start - 1]['kind'] == 'snapshot':
        _require(rows[start - 1]['url'] == listing)
        start -= 1
    _require(start >= 3)
    status, _ = _document(rows[start - 3:start], listing)
    status_url, gesture = listing, None

    # The old page can render again while its replacement is loading. These
    # samples cannot establish the new document's contents.
    transition = []
    index += 1
    while index < len(rows):
        event = rows[index]
        index += 1
        if event['kind'] == 'snapshot' and event['url'] == listing:
            continue
        transition.append(event)
        if event['kind'] == 'navigation':
            break
    _require(transition and transition[-1]['kind'] == 'navigation')
    mode = transition[-1]['mode']
    if mode == 'sameDocument':
        _require(len(transition) == 1 and transition[0]['url'] == detail
                 and listing_origin == detail_origin)
    else:
        status, gesture = _document(transition, detail)
        status_url = detail

    rendered = None
    while index < len(rows) and rows[index]['kind'] == 'snapshot':
        rendered = rows[index]
        _require(rendered['url'] == detail)
        index += 1
    _require(rendered and rendered['text'].strip()
             and (anchor is None or anchor in rendered['anchors']))
    if mode == 'sameDocument':
        _require(rendered['text'].strip() != source['text'].strip())
    return deepcopy(dict(tab=tab, listing=source, activation=activation, detail=rendered,
                         mode=mode, status=status, statusUrl=status_url, userGesture=gesture))
