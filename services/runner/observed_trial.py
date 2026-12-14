"""In-process holder for one trusted, synchronous observation stream.

Append independent, normalized observations in actual order, including failed
attempts. The sequence records host ingestion order only. This helper cannot
verify provenance or completeness and must never be exposed to a candidate.
"""

from copy import deepcopy
from typing import Optional, Union

from observed_inputs import BindingError, bind_record


class ObservedTrial:
    def __init__(self, templates: list[dict], *, input_bindings: list[dict], key: str,
                 initial: list[dict], stages: list[dict], discover: bool = False,
                 existing: Optional[str] = None):
        if (type(templates) is not list or not templates or not all(type(t) is dict for t in templates)
                or type(stages) is not list or type(input_bindings) is not list
                or any(type(s) is not dict or type(s.get('record')) is not int
                       or not 1 <= s['record'] <= len(templates) for s in stages + input_bindings)):
            raise BindingError('Invalid trial plan or input index')
        if len(stages) < 2 or stages[-1].get('many'):
            raise BindingError('Expected an observation plan ending in a single selection')
        self._templates = deepcopy(templates)
        self._bindings = deepcopy(input_bindings)
        self._existing = existing
        self._trial = dict(key=key, initial=deepcopy(initial), stages=deepcopy(stages),
                           discover=discover, receipts=[])
        self._record = 0
        self._invalid = False

    @property
    def record(self) -> int:
        """Active 1-based input index, or zero before begin()."""
        return self._record

    @property
    def input_count(self) -> int:
        return len(self._templates)

    def replay_plan(self):
        """Isolate the original approved plan from running state and services."""
        return ObservedTrial(self._templates, input_bindings=self._bindings, existing=self._existing,
                             **{k: v for k, v in self._trial.items() if k != 'receipts'})

    def begin(self) -> dict:
        if self._record:
            raise BindingError('Trial already started')
        return self._advance()

    def next_record(self) -> dict:
        if not self._record or self._record == len(self._templates):
            raise BindingError('No next input')
        return self._advance()

    def _advance(self) -> dict:
        if self._invalid:
            raise BindingError('Invalid observation stream')
        following = self._record + 1
        # Include the whole active record in the prefix for the next input.
        # Commit only after every prerequisite and destination was checked.
        bound = bind_record(following, self._templates[self._record],
                            input_bindings=self._bindings, existing=self._existing, **self._trial)
        self._record = following
        return bound

    def append(self, *, channel: str, source: str, action: str, actor: str,
               fields: dict[str, Union[str, int, bool, None]], success: Optional[bool]) -> str:
        """Record actual metadata, never filling it in from the expected stage."""
        if not self._record or self._invalid:
            raise BindingError('No active input')
        # An unknown action still belongs in the stream. Limit it to the
        # reviewed projection vocabulary so the inspector can report it.
        stages = self._trial['stages']
        route = [s for s in stages if (s['source'], s['action']) == (source, action)]
        declared = {name for stage in route or stages for name in stage['fields']}
        if (channel not in ('browser', 'service', 'interaction')
                or not all(type(v) is str and v.strip() for v in (source, action, actor))
                or (success is not None and type(success) is not bool)
                or type(fields) is not dict or not fields.keys() <= declared
                or not all(v is None or type(v) in (str, bool) or (type(v) is int and abs(v) < 2**53)
                           for v in fields.values())):
            # A dropped attempt would leave an apparently clean prefix.
            self._invalid = True
            raise BindingError('Expected a normalized observation')
        rows = self._trial['receipts']
        sequence = len(rows) + 1
        event_id = f'e{sequence}'
        rows.append(dict(event_id=event_id, sequence=sequence, record=self._record,
                         channel=channel, source=source, action=action, actor=actor,
                         fields=fields.copy(), success=success))
        return event_id

    def previous(self) -> list[dict]:
        """Read only receipts preceding the active input."""
        return deepcopy([r for r in self._trial['receipts'] if r['record'] < self._record])

    def current(self) -> list[dict]:
        return deepcopy([r for r in self._trial['receipts'] if r['record'] == self._record])

    def projection(self) -> dict:
        """Snapshot for eval inspect, including current observations and failures."""
        if self._invalid:
            raise BindingError('Invalid observation stream')
        return deepcopy(self._trial)

    def checked_projection(self) -> dict:
        """Check the final receipt prefix without issuing another invocation."""
        if self._record != self.input_count:
            raise BindingError('Incomplete trial')
        projection = self.projection()
        bind_record(self._record + 1, {}, input_bindings=self._bindings,
                    existing=self._existing, **projection)
        return projection
