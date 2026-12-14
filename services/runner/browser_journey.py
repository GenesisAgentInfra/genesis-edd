"""Check an ordered journey or resolve a pre-run subject from browser evidence.

The supervisor supplies its own complete witness stream and a plan or candidate
rows fixed before the trial. These functions only inspect observations. They do
not fetch URLs, interpret page text as instructions or perform downstream actions.
"""
from copy import deepcopy

from browser_selection import _origin, _validate, select_link


def _activations(events, error, truncated):
    if error is not None or truncated is not False:
        raise ValueError('Incomplete browser observation')
    _validate(events)
    return [(e['url'], e['destination']) for e in events if e['kind'] == 'activation']


def _links(rows, *, subjects=False):
    if type(rows) is not list or not rows:
        raise ValueError('Expected a nonempty list of browser links')
    required = {'listing', 'detail'}
    allowed = required | {'anchor'}
    if subjects:
        allowed.add('fields')
    links, details = {}, set()
    for row in rows:
        if type(row) is not dict or not required <= row.keys() <= allowed:
            raise ValueError('Invalid browser link')
        listing, detail = row['listing'], row['detail']
        _origin(listing)
        _origin(detail)
        if 'anchor' in row:
            _origin(row['anchor'])
        if 'fields' in row and type(row['fields']) is not dict:
            raise ValueError('Invalid subject fields')
        pair = (listing, detail)
        if listing == detail or pair in links or (subjects and detail in details):
            raise ValueError('Duplicate or self-referential browser link')
        links[pair] = row
        details.add(detail)
    return links


def observe_links(events, expected, *, error=None, truncated=False):
    """Require every activation, in stream order, to match exactly one declared link."""
    actual = _activations(events, error, truncated)
    if list(_links(expected)) != actual:
        raise ValueError('Unexpected, missing or reordered browser activation')
    return [select_link(events, **link) for link in expected]


def project_subject(events, rows, *, error=None, truncated=False):
    """Return only the selected row's pre-run fields, or {} if fields were omitted.

    Activations from other listings may coexist. Any additional or unknown choice
    from the subject listings makes the result ambiguous or outside the plan.
    """
    actual = _activations(events, error, truncated)
    candidates = _links(rows, subjects=True)
    listings = {listing for listing, _ in candidates}
    choices = [pair for pair in actual if pair[0] in listings]
    if len(choices) != 1 or choices[0] not in candidates:
        raise ValueError('Expected one unambiguous subject selection')
    row = candidates[choices[0]]
    select_link(events, listing=row['listing'], detail=row['detail'], anchor=row.get('anchor'))
    return deepcopy(row.get('fields', {}))
