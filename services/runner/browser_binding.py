"""Bridge a reviewed JSONL design to trusted, data-only browser selection.

The host fixes the design, eligible pages, prior records, projection stages
and origin before launch. An approval, delivery and persistence checks still
need their own independent sources. Nothing here issues a request or authenticates
a run. Live access and controlled replay are separate provider decisions.
"""
from copy import deepcopy
import json
from urllib.parse import urlsplit

from browser_journey import project_subject
from observed_inputs import BindingError, bind_record
from observed_trial import ObservedTrial


def _require(ok):
    if not ok:
        raise BindingError('Expected an unambiguous, reviewed browser binding')


def _unique(pairs):
    result = dict(pairs)
    _require(len(pairs) == len(result))
    return result


def _inputs(design):
    case = design['journey_case']
    _require(design.get('design_version') == 1 and design.get('draft') is False
             and case.get('desktop') is True and isinstance(case['instruction'], str))
    inputs = [json.loads(row, object_pairs_hook=_unique) for row in case['instruction'].split('\n') if row.strip()]
    _require(type(design['records']) is int and len(inputs) == design['records']
             and all(type(row) is dict for row in inputs))
    _require(all(p.get('status') in ('observation_required', 'initial_required') for p in design['input_plan']))
    _require(len(design['input_plan']) == len(design['input_bindings']) > 0)
    # Do not treat an observed string as a query, handoff rule or command.
    for key in ('lookups', 'stages', 'services', 'receipts'):
        _require('{{' not in json.dumps(case.get(key)))
    return inputs


class BrowserBinding:
    """One selected subject, joined to a unique row identified before the run.

    The first observation must be from a declared listing. For later records
    append trusted, projected events to trial, then call trial.next_record().
    The caller must supply an isolated capture for that first record, never
    events from another input or from the application under evaluation.
    """
    def __init__(self, design, *, key, initial, stages, rows, existing=None):
        try:
            templates = _inputs(design)
            source = stages[0]
            _require(source['channel'] == 'browser' and source['record'] == 1
                     and not source.get('many') and key in source['fields'])
            needs = [n for stage in design['journey_case']['stages'] if stage.get('record') == 1
                     for n in stage['needs'] if n.get('interface') == 'browser'
                     and n['service'] == source['source'] and n['route'] == source['action']]
            _require(len(needs) == 1 and source['action'].startswith('GET /'))
            start = needs[0]['origin'] + source['action'][4:]
            _require(rows and all(row['listing'] == start and set(row['fields']) == set(source['fields'])
                                  for row in rows))
            _require(len({row['fields'][key] for row in rows}) == len(rows))
            for row in rows:
                # A pre-approved listing does not grant a new detail origin.
                url = urlsplit(row['detail'])
                _require(url.scheme + '://' + url.netloc == needs[0]['origin'])
            options = dict(key=key, initial=initial, stages=stages, existing=existing,
                           input_bindings=design['input_bindings'])
            bind_record(1, templates[0], receipts=[], **options)
            self.trial = ObservedTrial(templates, **options)
            self._rows = deepcopy(rows)
            self._source = deepcopy(source)
            self._used = False
        except (IndexError, KeyError, TypeError, ValueError, AttributeError) as exc:
            raise BindingError('Invalid browser binding plan') from exc

    def observe(self, events, *, actor, error, truncated):
        _require(not self._used and self.trial.record == 1 and not self.trial.current())
        self._used = True
        fields = project_subject(events, self._rows, error=error, truncated=truncated)
        _require(actor == self._source['actor'])
        return self.trial.append(channel='browser', source=self._source['source'], action=self._source['action'],
                                 actor=actor, fields=fields, success=True)
