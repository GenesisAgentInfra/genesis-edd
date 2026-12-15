"""Trusted synchronous dispatch and advisory replay for one isolated trial.

The adapter observer must capture each actual JSON input at delivery and fence
the corresponding independent events before reporting complete=True. Include
all attempts in observation order. Never source this data from an invocation's
return value, the candidate or a previous trial. A complete marker is required,
but this consistency check cannot establish authenticity or completeness.
"""

from copy import deepcopy
from typing import Callable

from observed_inputs import BindingError
from observed_trial import ObservedTrial


def _same_json(expected, actual):
    # Python equality alone would accept a changed approval (True == 1).
    if type(expected) is not type(actual):
        return False
    if type(expected) is dict:
        return (expected.keys() == actual.keys()
                and all(_same_json(v, actual[k]) for k, v in expected.items()))
    if type(expected) is list:
        return len(expected) == len(actual) and all(map(_same_json, expected, actual))
    return expected == actual


def _consume(trial, expected, batch):
    if (type(batch) is not dict or batch.keys() != {'record', 'complete', 'inputs', 'events'}
            or type(batch['record']) is not int or batch['record'] != trial.record
            or batch['complete'] is not True or type(batch['inputs']) is not list
            or len(batch['inputs']) != 1 or type(batch['events']) is not list or not batch['events']):
        raise BindingError('Incomplete or ambiguous capture')
    if not _same_json(expected, batch['inputs'][0]):
        raise BindingError('Delivered input differs from the independently bound record')
    for row in batch['events']:
        if type(row) is not dict or row.keys() != {'channel', 'source', 'action', 'actor', 'success', 'fields'}:
            raise BindingError('Expected a normalized observation')
        trial.append(**row)


def check_delivery(plan: ObservedTrial, observations: list[dict]) -> dict:
    """Rebind against the original plan and recorded stream, without dispatch."""
    replay = plan.replay_plan()
    if type(observations) is not list or len(observations) != replay.input_count:
        raise BindingError('Unexpected observation count')
    for batch in observations:
        expected = replay.next_record() if replay.record else replay.begin()
        _consume(replay, expected, batch)
    return dict(projection=replay.checked_projection(), advisory=True, verdict=None)


def drive_trial(trial: ObservedTrial, invoke: Callable[[int, dict], object],
                drain: Callable[[int], dict]) -> dict:
    """Dispatch once per input and stop before the next call on any disagreement.

    drain(record) returns {record, complete, inputs: [actual], events: [...]},
    with events in ObservedTrial.append format. No retry after a partial dispatch.
    Keep the resulting observations private to this trial.
    """
    if trial.record or not callable(invoke) or not callable(drain):
        raise BindingError('Expected a fresh trial and trusted callbacks')
    plan = trial.replay_plan()
    captures = []
    for record in range(1, plan.input_count + 1):
        expected = trial.begin() if record == 1 else trial.next_record()
        invoke(record, deepcopy(expected))
        batch = deepcopy(drain(record))
        _consume(trial, expected, batch)
        captures.append(batch)
    report = check_delivery(plan, captures)
    if not _same_json(report['projection'], trial.projection()):
        raise BindingError('Observed stream differs from independent replay')
    return dict(report, observations=captures)
