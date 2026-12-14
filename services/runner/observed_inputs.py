"""Bind one JSON input on the trusted side of an offline trial.

The provider must supply a reviewed projection plan, a pre-trial snapshot and
the complete, independently observed receipt prefix, including failed attempts.
As in observed-subject.js the sequence is a common clock across all sources.
A channel label cannot authenticate a receipt. Never use agent output as the
observer, expose these arguments to the agent or persist the resulting values
in the design. Only reviewed, inert JSON data fields are suitable destinations.
"""

import math
import re


class BindingError(ValueError):
    """A prerequisite was not established. Messages omit projected data."""


_NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_-]*')
_SLOT = re.compile(r'\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}')
_LOCATION = re.compile(r'^\s*([./~\\]|[A-Za-z][A-Za-z0-9+.-]*:\S)|://|/\{\{|\}\}/')
_RESERVED = set("""
    url uri path endpoint origin host href route command cmd argv script shell
    password passwd credential credentials secret token apikey authorization cookie
    header headers privatekey accesskey auth args exec env session approved consent
    approve authorized actor action service channel source driver
""".split())
_SUFFIX = re.compile(r'(apikey|privatekey|accesskey|actionid|password|secret|token|credential|authorization|cookie|command|endpoint|url|path)$')
_TYPES = {'string': str, 'integer': int, 'boolean': bool}
_ORIGIN = {'record', 'channel', 'source', 'action'}
_SELECT = _ORIGIN | {'actor', 'fields'}


def _require(condition, message):
    if not condition:
        raise BindingError(message)


def _integer(value):
    return type(value) is int and abs(value) < 2**53


def _text(value):
    # JavaScript also treats a BOM as whitespace. Keep nonblank IDs intact.
    return type(value) is str and re.search(r'[^\s\ufeff]', value) is not None


def _identifier(value):
    return _text(value) or _integer(value)


def _name(value):
    return (_text(value) and _NAME.fullmatch(value)
            and value not in ('__proto__', 'constructor', 'prototype'))


def _safe(value):
    if not _name(value):
        return False
    words = re.split('[_-]+', re.sub('([a-z0-9])([A-Z])', r'\1_\2', value).lower())
    return not (_RESERVED.intersection(words) or _SUFFIX.search(''.join(words)))


def _valid_path(path, kind):
    if (type(path) is not list or not path or type(path[0]) is not str
            or not all(p == '$event' or _safe(p) or (_integer(p) and p >= 0) for p in path)):
        return False
    if '$event' not in path:
        return True
    tail = path[path.index('$event') + 1:]
    return kind == 'string' and (tail == ['contains'] or
                                 len(tail) == 2 and tail[0] == 'contains' and _integer(tail[1]))


def _plan(key, stages, existing):
    _require(_name(key) and (existing is None or _safe(existing))
             and type(stages) is list and stages and type(stages[0]) is dict
             and stages[0].get('channel') == 'browser', 'Expected browser observation plan')
    routes, names, bound = {}, set(), {key}
    single, previous = False, 0
    for stage in stages:
        _require(type(stage) is dict and _SELECT | {'name'} <= stage.keys()
                 <= _SELECT | {'name', 'key', 'many', 'existing'}, 'Invalid stage')
        join, fields = stage.get('key', key), stage['fields']
        many, record = stage.get('many', False), stage['record']
        _require(all(_text(stage[k]) for k in ('source', 'action', 'actor'))
                 and stage['channel'] in ('browser', 'service', 'interaction')
                 and _integer(record) and record > 0 and record >= previous
                 and type(many) is bool and not (many and single)
                 and _name(stage['name']) and stage['name'] not in names
                 and type(fields) is list and all(map(_name, fields))
                 and len(set(fields)) == len(fields) and join in fields
                 and (join in bound or (routes and join == stage.get('existing')))
                 and ('existing' not in stage or stage['existing'] in fields),
                 'Invalid stage projection')
        route = stage['source'], stage['action']
        _require(route not in routes, 'Ambiguous action route')
        routes[route] = stage
        names.add(stage['name'])
        bound.update(fields)
        single, previous = not many, record
    return routes


def _existing_fields(routes, existing):
    return ({s.get('existing') for s in routes.values()} | {existing}) - {None}


def _bindings(bindings, routes, existing):
    targets, kinds = {}, {}
    initial_fields = _existing_fields(routes, existing)
    _require(type(bindings) is list, 'Expected input bindings')
    for binding in bindings:
        _require(type(binding) is dict and set(binding) == {'record', 'path', 'field', 'type', 'from'},
                 'Invalid binding')
        record, path, field, kind, origin = (binding[k] for k in ('record', 'path', 'field', 'type', 'from'))
        _require(_integer(record) and record > 1 and _safe(field) and _text(kind)
                 and kind in _TYPES and kinds.setdefault(field, kind) == kind
                 and _valid_path(path, kind), 'Unsafe or invalid binding')
        if '$event' in path:
            _require(any(s['channel'] == 'interaction' and s['record'] == record
                         for s in routes.values()), 'Missing interaction stage')
        if origin == 'initial':
            _require(field == existing and kind != 'boolean', 'Unverified initial field')
        else:
            _require(type(origin) is dict and origin.keys() == _ORIGIN and _integer(origin['record'])
                     and origin['record'] < record and all(_text(origin[k]) for k in _ORIGIN - {'record'}),
                     'Expected an earlier observation')
            stage = routes.get((origin['source'], origin['action']))
            _require(stage and all(stage[k] == v for k, v in origin.items())
                     and field in stage['fields'] and field not in initial_fields,
                     'Unknown or untrusted field origin')
        fields = targets.setdefault(record, {}).setdefault(tuple(path), {})
        _require(field not in fields, 'Duplicate binding')
        fields[field] = _TYPES[kind]
    return targets, {k: _TYPES[v] for k, v in kinds.items()}


def _observed(record, key, initial, routes, receipts, discover, existing, targets, kinds):
    _require(type(discover) is bool and type(initial) is list and type(receipts) is list,
             'Invalid observation inputs')
    seeds, columns = {}, set()
    existing_ids = {k: set() for k in _existing_fields(routes, existing)}
    for row in initial:
        _require(type(row) is dict and _identifier(row.get(key)) and row[key] not in seeds
                 and all(_name(k) and (_identifier(v) or type(v) is bool or v is None)
                         and (k not in kinds or type(v) is kinds[k])
                         for k, v in row.items()), 'Invalid or ambiguous initial row')
        seeds[row[key]] = row
        columns.update(row)
        for k in existing_ids.keys() & row.keys():
            _require(_identifier(row[k]) and row[k] not in existing_ids[k],
                     'Invalid or ambiguous existing identity')
            existing_ids[k].add(row[k])

    ids, times, groups = set(), set(), {}
    for row in receipts:
        _require(type(row) is dict and row.keys() == _SELECT | {'event_id', 'sequence', 'success'}
                 and _text(row['event_id']) and row['event_id'] not in ids
                 and _integer(row['sequence']) and row['sequence'] > 0 and row['sequence'] not in times
                 and _integer(row['record']) and row['record'] < record and row['success'] is True
                 and _text(row['source']) and _text(row['action']), 'Rejected or ambiguous receipt')
        ids.add(row['event_id'])
        times.add(row['sequence'])
        route = row['source'], row['action']
        stage, data = routes.get(route), row['fields']
        _require(stage and all(row[k] == stage[k] for k in ('channel', 'actor', 'record'))
                 and type(data) is dict and data.keys() == set(stage['fields'])
                 and all((_identifier(v) or type(v) is bool)
                         and (k not in kinds or type(v) is kinds[k]) for k, v in data.items()),
                 'Receipt does not match plan')
        groups.setdefault(route, []).append(row)

    # Each branch carries only immutable, exactly joined values. A later
    # approval cannot resolve an ambiguity at an earlier input boundary.
    branches = [(row, 0) for row in initial]
    latest = previous = boundary = 0
    for i, (route, stage) in enumerate(routes.items()):
        join, required = stage.get('key', key), stage.get('existing')
        if any(previous < n <= min(stage['record'], record) for n in targets):
            chosen = _select(branches, seeds, key, existing)
            identity = chosen[0].get(join)
            _require(_identifier(identity) and sum(v.get(join) == identity for v, _ in branches) == 1,
                     'Missing or ambiguous selection identity')
            branches = [chosen]
        if stage['record'] >= record:
            break
        if previous != stage['record'] or not stage.get('many'):
            boundary = latest
        previous = stage['record']
        rows = groups.get(route, [])
        _require(rows and (stage.get('many') or len(rows) == 1), 'Missing or extra receipt')
        seen, following = set(), []
        for row in rows:
            fields, sequence = row['fields'], row['sequence']
            _require(_identifier(fields[join]), 'Invalid join identity')
            matches = [(v, s) for v, s in branches if _identifier(v.get(join)) and v[join] == fields[join]]
            if i == 0 and discover and not matches:
                matches = [({}, 0)]
            _require(len(matches) == 1, 'Missing or ambiguous predecessor')
            values, prior = matches[0]
            _require(sequence > max(prior, boundary) and all(
                k not in values or type(values[k]) is type(v) and values[k] == v
                for k, v in fields.items()), 'Out of order or inconsistent observation')
            merged = {**values, **fields}
            item = merged[key]
            _require(item not in seen, 'Duplicate observation or revision')
            if item in seeds:
                _require(columns.intersection(fields) <= seeds[item].keys(), 'Incomplete initial row')
            seen.add(item)
            if required:
                _require(_identifier(seeds.get(item, {}).get(required)), 'Missing existing record')
            latest = max(latest, sequence)
            following.append((merged, sequence))
        branches = following
    return _select(branches, seeds, key, existing)[0] if record in targets else {}


def _select(branches, seeds, key, existing):
    options = [(v, s) for v, s in branches if s and
               (existing is None or _identifier(seeds.get(v[key], {}).get(existing)))]
    _require(len(options) == 1, 'Missing or ambiguous observed subject')
    return options[0]


def _render(value, path, targets, fields):
    if type(value) is dict:
        _require(all(type(k) is str and '{{' not in k and '}}' not in k for k in value),
                 'Invalid or dynamic JSON key')
        return {k: _render(v, path + (k,), targets, fields) for k, v in value.items()}
    if type(value) is list:
        return [_render(v, path + (i,), targets, fields) for i, v in enumerate(value)]
    if type(value) is not str:
        _require(value is None or type(value) is bool or _integer(value)
                 or (type(value) is float and math.isfinite(value)), 'Invalid JSON scalar')
        return value
    if '{{' not in value and '}}' not in value:
        return value
    allowed = targets.pop(path, {})
    matches = list(_SLOT.finditer(value))
    _require(matches and {m[1] for m in matches} == allowed.keys() and not _LOCATION.search(value)
             and '{{{' not in value and '}}}' not in value,
             'Unknown or unsafe slot')
    for name, kind in allowed.items():
        _require(type(fields.get(name)) is kind, 'Missing or mistyped field')
    if _SLOT.fullmatch(value):
        result = fields[matches[0][1]]
    else:
        _require(all(t is str for t in allowed.values()), 'Embedded slots require strings')
        result = _SLOT.sub(lambda m: fields[m[1]], value)
    _require(type(result) is not str or ('{{' not in result and '}}' not in result),
             'Malformed or recursive slot')
    return result


def bind_record(record, template, *, input_bindings, key, initial, stages, receipts,
                discover=False, existing=None):
    """Return a fresh dict for one 1-based invocation or raise BindingError.

    Provide the full ordered stage plan and only receipts before this input.
    Set existing to select the sole observed item with that pre-run ID field.
    The approval, worker and write must still be observed independently.
    """
    _require(_integer(record) and record > 0 and type(template) is dict, 'Invalid input record')
    routes = _plan(key, stages, existing)
    targets, kinds = _bindings(input_bindings, routes, existing)
    fields = _observed(record, key, initial, routes, receipts, discover, existing, targets, kinds)
    current = targets.get(record, {})
    result = _render(template, (), current, fields)
    _require(not current, 'Missing binding destination')
    return result
